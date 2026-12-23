#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Networks, rpc } from "@stellar/stellar-sdk";
import { proxyCertificate } from "./certificate.js";
import { AlgolError } from "./errors.js";
import { options } from "./options.js";
import { prepareReport, type ReportTrial, type SaveReport } from "./report.js";
import { redact } from "./run.js";
import { scan } from "./scan.js";
import { trial } from "./trial.js";
import { trialExitCode } from "./verdict.js";

function requireTestnet(passphrase: string) {
  if (passphrase !== Networks.TESTNET)
    throw new AlgolError("Refusing the public network or any network other than Stellar Testnet.");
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
