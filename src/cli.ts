#!/usr/bin/env node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Networks, rpc } from "@stellar/stellar-sdk";
import { setup } from "./accounts.js";
import { proxyCertificate } from "./certificate.js";
import { amount, inspect } from "./ledger.js";
import { startProxy, type ProxyConfig } from "./proxy.js";
import { redact, run } from "./run.js";
import { exitCodes, faults, judge, type Fault, type Run } from "./verdict.js";

function options(args: string[]) {
  const separator = args.indexOf("--");
  if (args[0] !== "test" || separator < 1 || !args[separator + 1]) {
    throw new Error("Usage: algol test [--fault NAME] [--rpc URL] [--horizon URL] [--timeout SECONDS] [--json] -- COMMAND [ARGS...]");
  }
  const { values } = parseArgs({
    args: args.slice(1, separator),
    options: {
      fault: { type: "string", multiple: true },
      rpc: { type: "string", default: "https://soroban-testnet.stellar.org" },
      horizon: { type: "string", default: "https://horizon-testnet.stellar.org" },
      timeout: { type: "string", default: "120" },
      json: { type: "boolean" },
    },
  });
  const timeout = Number(values.timeout) * 1_000;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) {
    throw new Error("--timeout must be a positive number of seconds within the Node timer range.");
  }
  const selected = values.fault ?? faults;
  for (const name of selected) {
    if (!faults.some((fault) => fault === name)) throw new Error(`Choose --fault from: ${faults.join(", ")}.`);
  }
  return { ...values, timeout, selected: selected as readonly Fault[], command: args.slice(separator + 1) };
}

function requireTestnet(passphrase: string) {
  if (passphrase !== Networks.TESTNET) throw new Error("Refusing the public network or any network other than Stellar Testnet.");
}

async function trial(config: ProxyConfig & { bundle: string }, fault: Fault, command: string[], timeout: number) {
  const accounts = await setup(config.rpc);
  const payer = accounts.payer.publicKey();
  const { recipient, before } = accounts;
  const dir = await mkdtemp(resolve(".algol", "trial-"));
  try {
    const state = resolve(dir, "state");
    const caFile = resolve(dir, "ca.pem");
    await mkdir(state);
    await writeFile(caFile, config.bundle);
    const proxy = await startProxy(config, fault, before.ledger, timeout);
    const env = {
      ...process.env,
      NODE_EXTRA_CA_CERTS: caFile,
      STELLAR_RPC_URL: proxy.rpcUrl,
      STELLAR_HORIZON_URL: proxy.horizonUrl,
      STELLAR_NETWORK_PASSPHRASE: Networks.TESTNET,
      STELLAR_SECRET: accounts.payer.secret(),
      STELLAR_DESTINATION: recipient,
      STELLAR_AMOUNT: amount,
      STATE_DIR: state,
    };
    const runs: Run[] = [];
    async function attempt() {
      proxy.startRun();
      const result = await run(command, env, timeout);
      proxy.endRun(result);
      runs.push(result);
      return result;
    }
    try {
      const first = await attempt();
      await proxy.disarm();
      if (first.exitCode !== null && first.exitCode !== 0) await attempt();
    } finally {
      await proxy.close();
    }
    const { paid, txHashes, finalLedger, problem, payments } = await inspect(config.rpc, accounts, proxy.submissions.values(), timeout);
    const { faultHits } = proxy.evidence;
    const decision = judge({ fault, runs, faultHits, paid, problem: proxy.evidence.problem ?? problem });
    const events = [...proxy.events.values()];
    return { fault, ...decision, expected: 1, paid, payer, recipient, amount, finalLedger, faultHits, runs, txHashes, events, payments };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const trials = [];
let network: string | undefined;
try {
  const opts = options(args);
  const server = new rpc.Server(opts.rpc, { allowHttp: true, timeout: 15_000 });
  server.httpClient.defaults.maxRedirects = 0;
  network = (await server.getNetwork()).passphrase;
  requireTestnet(network);
  const horizon = new URL(opts.horizon);
  if (!horizon.pathname.endsWith("/")) horizon.pathname += "/";
  const root = await fetch(horizon, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!root.ok) throw new Error(`Could not verify the Horizon network (HTTP ${root.status}).`);
  requireTestnet((await root.json()).network_passphrase);

  const config = { rpc: server, horizon, ...await proxyCertificate() };
  await mkdir(".algol", { recursive: true });
  let code = 0;
  for (const fault of opts.selected) {
    const result = await trial(config, fault, opts.command, opts.timeout);
    trials.push(result);
    code = Math.max(code, exitCodes[result.verdict]);
    if (result.verdict === "NOT_PAID") console.error(`Warning: ${result.reason}`);
    if (!opts.json) console.log(`${fault}: ${result.verdict} (${result.paid}/${result.expected}) — ${result.reason}`);
  }
  if (opts.json) console.log(JSON.stringify({ version: 1, network, trials }));
  process.exitCode = code;
} catch (error) {
  const message = redact(error instanceof Error ? error.message : "Unable to set up the Testnet trial.");
  console.error(message);
  if (args.slice(0, args.indexOf("--")).includes("--json")) {
    console.log(JSON.stringify({ version: 1, network, trials, error: message }));
  }
  process.exitCode = 2;
}
