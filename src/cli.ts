#!/usr/bin/env node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Networks, rpc } from "@stellar/stellar-sdk";
import { setup } from "./accounts.js";
import { proxyCertificate } from "./certificate.js";
import { AlgolError } from "./errors.js";
import { amount, inspect } from "./ledger.js";
import { startProxy, type ProxyConfig } from "./proxy.js";
import { prepareReport, type ReportTrial, type SaveReport } from "./report.js";
import { redact, runApp } from "./run.js";
import { scan } from "./scan.js";
import { faults, judge, trialExitCode, type Fault } from "./verdict.js";

function options(args: string[]) {
  const separator = args.indexOf("--");
  if (args[0] !== "test" || separator < 1 || !args[separator + 1]) {
    throw new AlgolError(
      "Usage: algol test [--fault NAME] [--asset CODE] [--rpc URL] [--horizon URL] [--timeout SECONDS] [--report FILE] [--json] -- COMMAND [ARGS...]",
    );
  }
  const { values } = parseArgs({
    args: args.slice(1, separator),
    options: {
      fault: { type: "string", multiple: true },
      asset: { type: "string", default: "XLM" },
      rpc: { type: "string", default: "https://soroban-testnet.stellar.org" },
      horizon: { type: "string", default: "https://horizon-testnet.stellar.org" },
      timeout: { type: "string", default: "120" },
      report: { type: "string" },
      json: { type: "boolean" },
    },
  });
  if (!/^[A-Za-z0-9]{1,12}$/.test(values.asset)) {
    throw new AlgolError("--asset must be 1 to 12 letters or digits.");
  }
  if (/^(xlm|native)$/i.test(values.asset)) values.asset = "XLM";
  const timeout = Number(values.timeout) * 1_000;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) {
    throw new AlgolError(
      "--timeout must be a positive number of seconds within the Node timer range.",
    );
  }
  const selected = values.fault ?? faults;
  for (const name of selected) {
    if (!faults.some((fault) => fault === name))
      throw new AlgolError(`Choose --fault from: ${faults.join(", ")}.`);
  }
  return {
    ...values,
    timeout,
    selected: selected as readonly Fault[],
    command: args.slice(separator + 1),
  };
}

function requireTestnet(passphrase: string) {
  if (passphrase !== Networks.TESTNET)
    throw new AlgolError("Refusing the public network or any network other than Stellar Testnet.");
}

async function trial(
  config: ProxyConfig & { bundle: string; assetCode: string },
  fault: Fault,
  command: string[],
  timeout: number,
) {
  const accounts = await setup(config.rpc, config.horizon, config.assetCode);
  const payer = accounts.payer.publicKey();
  const { recipient, before, asset } = accounts;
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
      STELLAR_ASSET_CODE: asset.code,
      STELLAR_ASSET_ISSUER: asset.issuer,
      STATE_DIR: state,
    };
    const runs = await runApp(proxy, command, env, timeout);
    const { paid, txHashes, finalLedger, problem, payments } = await inspect(
      config.rpc,
      accounts,
      proxy.submissions.values(),
      timeout,
    );
    const { faultHits } = proxy.evidence;
    const decision = judge({
      fault,
      runs,
      faultHits,
      paid,
      problem: proxy.evidence.problem ?? problem,
    });
    const events = [...proxy.events.values()];
    return {
      fault,
      ...decision,
      expected: 1,
      paid,
      payer,
      recipient,
      amount,
      asset: asset.isNative() ? "XLM" : asset.toString(),
      finalLedger,
      faultHits,
      runs,
      txHashes,
      events,
      payments,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const trials: ReportTrial[] = [];
let network: string | undefined;
let report: SaveReport | undefined;
let step: string | undefined;
let failure: string | undefined;
if (args[0] === "scan") {
  process.exitCode = await scan(args.slice(1)).catch((error) => {
    console.error(redact(error.message));
    return 2;
  });
} else
  try {
    const opts = options(args);
    step = "Preparing the report";
    if (opts.report !== undefined) report = await prepareReport(opts.report);
    step = "Checking the RPC network";
    const server = new rpc.Server(opts.rpc, { allowHttp: true, timeout: 15_000 });
    server.httpClient.defaults.maxRedirects = 0;
    network = (await server.getNetwork()).passphrase;
    requireTestnet(network);
    step = "Checking the Horizon network";
    const horizon = new URL(opts.horizon);
    if (!horizon.pathname.endsWith("/")) horizon.pathname += "/";
    const root = await fetch(horizon, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!root.ok)
      throw new AlgolError(`Could not verify the Horizon network (HTTP ${root.status}).`);
    requireTestnet((await root.json()).network_passphrase);

    step = "Preparing the local proxy";
    const config = { rpc: server, horizon, assetCode: opts.asset, ...(await proxyCertificate()) };
    await mkdir(".algol", { recursive: true });
    let code = 0;
    for (const fault of opts.selected) {
      step = `Running the trial (${fault})`;
      const result = await trial(config, fault, opts.command, opts.timeout);
      trials.push(result);
      const trialCode = trialExitCode(fault, result.verdict);
      code = Math.max(code, trialCode);
      if (result.verdict === "NOT_PAID")
        console.error(`${trialCode === 0 ? "Warning" : "Error"}: ${result.reason}`);
      if (!opts.json)
        console.log(
          `${fault}: ${result.verdict} (${result.paid}/${result.expected}) — ${result.reason}`,
        );
    }
    if (opts.json) console.log(JSON.stringify({ version: 1, network, trials }));
    process.exitCode = code;
  } catch (error) {
    failure =
      error instanceof AlgolError
        ? error.message
        : `${step ?? "Reading the test options"} failed. See the terminal output for details.`;
    const message = redact(
      error instanceof Error ? error.message : "Unable to set up the Testnet trial.",
    );
    console.error(message);
    if (args.slice(0, args.indexOf("--")).includes("--json")) {
      console.log(JSON.stringify({ version: 1, network, trials, error: message }));
    }
    process.exitCode = 2;
  }

try {
  // Even invalid test options must replace a previous report. Never read the command's flags.
  if (!step && args[0] === "test") {
    const flags = args.slice(1, args.includes("--") ? args.indexOf("--") : undefined);
    const { values } = parseArgs({
      args: flags,
      options: { report: { type: "string" } },
      strict: false,
    });
    if (typeof values.report === "string" && !values.report.startsWith("-"))
      report = await prepareReport(values.report);
  }
  await report?.(trials, failure);
} catch {
  console.error("Could not write the test report. Check the output file and available space.");
  process.exitCode = 2;
}
