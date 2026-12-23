import { mkdir } from "node:fs/promises";
import { Networks, rpc } from "@stellar/stellar-sdk";
import { proxyCertificate } from "./certificate.js";
import { AlgolError, redact, shareableReason } from "./errors.js";
import { horizonNetwork } from "./horizon.js";
import { optionError, options, testCommand, type TestOptions } from "./options.js";
import { prepareReport, type SaveReport } from "./report.js";
import { watchTest, withTimeout } from "./stop.js";
import { trial, type Trial } from "./trial.js";
import { trialExitCode } from "./verdict.js";

export type Testnet = { rpc: rpc.Server; horizon: URL; signal: AbortSignal };

type Output = {
  trial: (result: Trial, code: number, json: boolean) => void;
  json: (network: string | undefined, trials: Trial[], error?: string) => void;
  error: (message: string) => void;
};

type Progress = { step: string; network?: string; trials: Trial[] };

export async function runTest(args: string[], print: Output) {
  const input = testCommand(args);
  const progress: Progress = { step: "Reading the test options", trials: [] };
  let opts: TestOptions | undefined;
  let report: SaveReport | undefined;
  let failure: string | undefined;
  let code = 2;
  using stop = watchTest();
  try {
    opts = options(input);
    progress.step = "Preparing the report";
    if (opts.report !== undefined) report = await prepareReport(opts.report);
    code = await runTrials(opts, progress, print.trial, stop);
    if (opts.json) print.json(progress.network, progress.trials);
  } catch (error) {
    stop.finish();
    const cause = stop.reason ?? error;
    failure = shareableReason(
      cause,
      `${progress.step} failed. See the terminal output for details.`,
    );
    const message = printFailure(print, cause, error, !opts);
    if (input.json) print.json(progress.network, progress.trials, message);
  }

  try {
    if (!opts && input.report !== undefined) report = await prepareReport(input.report);
    await report?.(progress.trials, failure);
  } catch {
    print.error("Could not write the test report. Check the output file and available space.");
    code = 2;
  }
  return stop.exitCode ?? code;
}

function printFailure(print: Output, cause: unknown, error: unknown, syntax: boolean) {
  const message = redact(
    cause instanceof Error ? cause.message : "Unable to set up the Testnet trial.",
  );
  print.error(syntax ? optionError("test", cause) : message);
  // A cleanup error can replace the original interruption in a finally block.
  if (error !== cause && !(error instanceof Error && error.name === "AbortError")) {
    print.error(redact(error instanceof Error ? error.message : String(error)));
  }
  return message;
}

async function runTrials(
  opts: TestOptions,
  progress: Progress,
  print: Output["trial"],
  stop: { signal: AbortSignal; finish(): void },
) {
  const { signal } = stop;
  progress.step = "Checking the RPC network";
  const server = new rpc.Server(opts.rpc, { allowHttp: true });
  server.httpClient.defaults.maxRedirects = 0;
  // The SDK's own timeout would replace fetchOptions.signal. Give each request both limits here.
  server.httpClient.interceptors.request.use((request) => ({
    ...request,
    fetchOptions: { signal: withTimeout(signal, 15_000) },
  }));
  progress.network = (await server.getNetwork()).passphrase;
  requireTestnet(progress.network);
  progress.step = "Checking the Horizon network";
  const horizon = await testnetHorizon(opts.horizon, signal);

  progress.step = "Preparing the local proxy";
  const config = {
    rpc: server,
    horizon,
    signal,
    assetCode: opts.asset,
    ...(await proxyCertificate(signal)),
  };
  await mkdir(".algol", { recursive: true });
  let code = 0;
  for (const fault of opts.selected) {
    signal.throwIfAborted();
    progress.step = `Running the trial (${fault})`;
    const result = await trial(config, fault, opts.command, opts.timeout);
    signal.throwIfAborted();
    progress.trials.push(result);
    if (progress.trials.length === opts.selected.length) stop.finish();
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

async function testnetHorizon(address: string, signal: AbortSignal) {
  const horizon = new URL(address);
  if (!horizon.pathname.endsWith("/")) horizon.pathname += "/";
  const root = await fetch(horizon, { redirect: "error", signal: withTimeout(signal, 15_000) });
  if (!root.ok) throw new AlgolError(`Could not verify the Horizon network (HTTP ${root.status}).`);
  const body: unknown = await root.json();
  requireTestnet(horizonNetwork(body));
  return horizon;
}
