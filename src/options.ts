import { parseArgs, type ParseArgsOptionDescriptor } from "node:util";
import { AlgolError, redact } from "./errors.js";
import { faults, type Fault } from "./verdict.js";

const usage = {
  test: "Usage: algol test [OPTIONS] -- COMMAND [ARGS...]",
  scan: "Usage: algol scan ADDRESS [OPTIONS]",
};

export const generalHelp = `Algol tests Stellar payouts on Testnet and looks for repeated payments.
${usage.test}
${usage.scan}
Run algol test --help or algol scan --help for options, or algol --version for the version.`;

type Flags = Record<string, ParseArgsOptionDescriptor & { value?: string; description: string }>;
const common = {
  json: { type: "boolean", description: "Print one JSON object instead of text." },
  help: { type: "boolean", short: "h", description: "Show this help and exit." },
} satisfies Flags;

const testFlags = {
  fault: {
    type: "string",
    value: "NAME",
    multiple: true,
    description: "Run one fault; repeat to select several (default: all).",
  },
  asset: { type: "string", value: "CODE", default: "XLM", description: "Asset to pay in." },
  rpc: {
    type: "string",
    value: "URL",
    default: "https://soroban-testnet.stellar.org",
    description: "Testnet RPC server.",
  },
  horizon: {
    type: "string",
    value: "URL",
    default: "https://horizon-testnet.stellar.org",
    description: "Testnet Horizon server.",
  },
  timeout: {
    type: "string",
    value: "SECONDS",
    default: "120",
    description: "Time limit for each run and for the final lookups.",
  },
  report: { type: "string", value: "FILE", description: "Save an HTML report (default: no file)." },
  ...common,
} satisfies Flags;

export const scanFlags = {
  horizon: {
    type: "string",
    value: "URL",
    default: "https://horizon.stellar.org",
    description: "Horizon server to read.",
  },
  limit: {
    type: "string",
    value: "N",
    default: "1000",
    description: "Read at most N records, newest first.",
  },
  ...common,
} satisfies Flags;

export function wantsHelp(args: string[]) {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--help" || arg === `-${common.help.short}`) return true;
  }
  return false;
}

export function commandHelp(command: keyof typeof usage) {
  const flags: Flags = command === "test" ? testFlags : scanFlags;
  const lines = Object.entries(flags).map(([name, option]) => {
    const short = option.short ? `-${option.short}, ` : "";
    const value = option.value ? ` ${option.value}` : "";
    const flag = `${short}--${name}${value}`;
    const fallback = typeof option.default === "string" ? ` Default: ${option.default}` : "";
    return `  ${flag.padEnd(20)}${option.description}${fallback}`;
  });
  const about =
    command === "test"
      ? `Test a payout on Testnet. Everything after -- belongs to the command.\nFaults: ${faults.join(", ")}`
      : "Look for repeated outgoing payments from a Stellar account.";
  return [usage[command], about, "", ...lines].join("\n");
}

export function optionError(command: keyof typeof usage, error: unknown) {
  // Node's advice about putting unknown flags after -- is wrong for Algol.
  const message =
    error instanceof Error
      ? error.message.split(/\r?\n| To specify a positional/)[0]
      : "Invalid options.";
  return `${redact(message)}\nRun algol ${command} --help.`;
}

export type TestOptions = {
  rpc: string;
  horizon: string;
  asset: string;
  timeout: number;
  selected: readonly Fault[];
  report?: string;
  json: boolean;
  command: string[];
};

export function testCommand(args: string[]) {
  const separator = args.indexOf("--");
  const flags = separator < 0 ? args : args.slice(0, separator);
  const command = separator < 0 ? [] : args.slice(separator + 1);
  // Even a syntax error must retire an old report. Never look for output flags in the command.
  const { values } = parseArgs({
    args: flags,
    options: { report: testFlags.report },
    strict: false,
  });
  const file = values.report;
  const report = typeof file === "string" && !file.startsWith("-") ? file : undefined;
  return { flags, command, report, json: flags.includes("--json") };
}

function isFault(name: string): name is Fault {
  return faults.some((fault) => fault === name);
}

type Input = { flags: string[]; command: string[] };

export function options({ flags, command }: Input): TestOptions {
  const { values, positionals } = parseArgs({
    args: flags,
    options: testFlags,
    allowPositionals: true,
  });
  if (positionals.length) throw new AlgolError(`Put -- before the command. ${usage.test}`);
  if (!command[0]) throw new AlgolError(`Missing command after --. ${usage.test}`);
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
  if (!selected.every(isFault)) throw new AlgolError(`Choose --fault from: ${faults.join(", ")}.`);
  return { ...values, timeout, selected, command, json: values.json ?? false };
}
