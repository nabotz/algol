#!/usr/bin/env node
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Networks, rpc } from "@stellar/stellar-sdk";
import { setup } from "./accounts.js";
import { amount, inspect } from "./ledger.js";
import { startProxy } from "./proxy.js";
import { redact, run } from "./run.js";
import { exitCodes, faults, judge, type Fault } from "./verdict.js";

function options(args: string[]) {
  const separator = args.indexOf("--");
  if (args[0] !== "test" || separator < 1 || !args[separator + 1]) {
    throw new Error("Usage: algol test [--fault NAME] [--rpc URL] [--timeout SECONDS] [--json] -- COMMAND [ARGS...]");
  }
  const { values } = parseArgs({
    args: args.slice(1, separator),
    options: {
      fault: { type: "string", multiple: true },
      rpc: { type: "string", default: "https://soroban-testnet.stellar.org" },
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

async function trial(server: rpc.Server, fault: Fault, command: string[], timeout: number) {
  const accounts = await setup(server);
  const payer = accounts.payer.publicKey();
  const { recipient, before } = accounts;
  await mkdir(".algol", { recursive: true });
  const state = await mkdtemp(resolve(".algol", "trial-"));
  try {
    const proxy = await startProxy(server, fault, before.ledger, timeout);
    const env = {
      ...process.env,
      STELLAR_RPC_URL: proxy.url,
      STELLAR_NETWORK_PASSPHRASE: Networks.TESTNET,
      STELLAR_SECRET: accounts.payer.secret(),
      STELLAR_DESTINATION: recipient,
      STELLAR_AMOUNT: amount,
      STATE_DIR: state,
    };
    const runs = [];
    try {
      const first = await run(command, env, timeout);
      runs.push(first);
      await proxy.disarm();
      if (first.exitCode !== null && first.exitCode !== 0) runs.push(await run(command, env, timeout));
    } finally {
      await proxy.close();
    }
    const { paid, txHashes, finalLedger, problem } = await inspect(server, accounts, proxy.submissions.values(), timeout);
    const { faultHits } = proxy.evidence;
    const decision = judge({ fault, runs, faultHits, paid, problem: proxy.evidence.problem ?? problem });
    return { fault, ...decision, expected: 1, paid, payer, recipient, amount, finalLedger, faultHits, runs, txHashes };
  } finally {
    await rm(state, { recursive: true, force: true });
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
  if (network !== Networks.TESTNET) throw new Error("Refusing the public network or any network other than Stellar Testnet.");
  let code = 0;
  for (const fault of opts.selected) {
    const result = await trial(server, fault, opts.command, opts.timeout);
    trials.push(result);
    code = Math.max(code, exitCodes[result.verdict]);
    if (result.verdict === "NOT_PAID") console.error(`Warning: ${result.reason}`);
    if (!opts.json) console.log(`${fault}: ${result.verdict} (${result.paid}/${result.expected}) — ${result.reason}`);
  }
  if (opts.json) console.log(JSON.stringify({ version: 1, network, trials }));
  process.exitCode = code;
} catch (error) {
  const message = redact(error instanceof Error ? error.message : "Unable to set up the Testnet RPC trial.");
  console.error(message);
  if (args.slice(0, args.indexOf("--")).includes("--json")) {
    console.log(JSON.stringify({ version: 1, network, trials, error: message }));
  }
  process.exitCode = 2;
}
