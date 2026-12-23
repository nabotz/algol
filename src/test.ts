import { mkdirSync } from "node:fs";
import { Networks, rpc } from "@stellar/stellar-sdk";
import { proxyCertificate } from "./certificate.js";
import { AlgolError, redact, shareableReason } from "./errors.js";
import { horizonNetwork } from "./horizon.js";
import { field } from "./json.js";
import { optionError, options, testCommand, type TestOptions } from "./options.js";
import { prepareReport, type SaveReport } from "./report.js";
import { watchTest } from "./stop.js";
import { trial, type Trial } from "./trial.js";
import { trialExitCode } from "./verdict.js";

type Output = {
  trial: (result: Trial, code: number, json: boolean) => void;
  json: (line: string) => void;
  error: (message: string) => void;
};

type Progress = { step: string; network?: string; trials: Trial[] };

export async function runTest(args: string[], print: Output) {
  const input = testCommand(args);
  const progress: Progress = { step: "Reading the test options", trials: [] };
  const json = (error?: string) =>
    JSON.stringify({ version: 1, network: progress.network, trials: progress.trials, error });
  let opts: TestOptions | undefined;
  let report: SaveReport | undefined;

  function finish(code: number, failure?: string) {
    try {
      if (!opts && input.report !== undefined) report = prepareReport(input.report);
      report?.(progress.trials, failure);
      return code;
    } catch {
      print.error("Could not write the test report. Check the output file and available space.");
      return 2;
    }
  }

  try {
    opts = options(input);
    progress.step = "Preparing the report";
    if (opts.report !== undefined) report = prepareReport(opts.report);
    const unwatch = watchTest(opts, progress.trials, report, json);
    try {
      const code = await runTrials(opts, progress, print.trial);
      if (opts.json) print.json(json());
      return finish(code);
    } finally {
      unwatch();
    }
  } catch (error) {
    const failure = shareableReason(
      error,
      `${progress.step} failed. See the terminal output for details.`,
    );
    const message = redact(
      error instanceof Error ? error.message : "Unable to set up the Testnet trial.",
    );
    print.error(opts ? message : optionError("test", error));
    if (input.json) print.json(json(message));
    return finish(2, failure);
  }
}

async function runTrials(opts: TestOptions, progress: Progress, print: Output["trial"]) {
  progress.step = "Checking the RPC network";
  const rpcCheck = await checkRpc(opts.rpc).catch(() => undefined);
  if (!rpcCheck) throw new AlgolError("Could not reach a Stellar RPC server. Check --rpc.");
  progress.network = rpcCheck.network;
  requireTestnet(progress.network);
  progress.step = "Checking the Horizon network";
  const horizonCheck = await checkHorizon(opts.horizon).catch(() => undefined);
  if (!horizonCheck)
    throw new AlgolError("Could not reach a Stellar Horizon server. Check --horizon.");
  requireTestnet(horizonCheck.network);

  progress.step = "Preparing the local proxy";
  const config = {
    rpc: rpcCheck.server,
    horizon: horizonCheck.horizon,
    assetCode: opts.asset,
    ...(await proxyCertificate()),
  };
  mkdirSync(".algol", { recursive: true });
  let code = 0;
  for (const fault of opts.selected) {
    progress.step = `Running the trial (${fault})`;
    const result = await trial(config, fault, opts.command, opts.timeout);
    progress.trials.push(result);
    const trialCode = trialExitCode(fault, result.verdict);
    code = Math.max(code, trialCode);
    print(result, trialCode, opts.json);
  }
  return code;
}

function requireTestnet(passphrase: unknown) {
  if (passphrase !== Networks.TESTNET)
    throw new AlgolError("Refusing the public network or any network other than Stellar Testnet.");
}

async function checkRpc(address: string) {
  const server = new rpc.Server(address, { allowHttp: true, timeout: 15_000 });
  server.httpClient.defaults.maxRedirects = 0;
  const network = field(await server.getNetwork(), "passphrase");
  if (typeof network !== "string" || !network) return undefined;
  return { server, network };
}

async function checkHorizon(address: string) {
  const horizon = new URL(address);
  if (!horizon.pathname.endsWith("/")) horizon.pathname += "/";
  const root = await fetch(horizon, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!root.ok) return undefined;
  return { horizon, network: horizonNetwork(await root.json()) };
}
