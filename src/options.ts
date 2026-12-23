import { parseArgs } from "node:util";
import { AlgolError } from "./errors.js";
import { faults, type Fault } from "./verdict.js";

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

type Input = { name: string; flags: string[]; command: string[] };

export function testCommand(args: string[]) {
  const separator = args.indexOf("--");
  const flags = args.slice(1, separator < 0 ? undefined : separator);
  const command = separator < 0 ? [] : args.slice(separator + 1);
  // Even a syntax error must retire an old report. Never look for output flags in the command.
  const report = args[0] === "test" ? reportFile(flags) : undefined;
  return {
    name: args[0],
    flags,
    command,
    report,
    json: args.slice(0, separator).includes("--json"),
  };
}

function reportFile(flags: string[]) {
  let file: string | undefined;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (flag === "--report") file = flags[++i];
    else if (flag.startsWith("--report=")) file = flag.slice("--report=".length);
  }
  return file?.startsWith("-") ? undefined : file;
}

function isFault(name: string): name is Fault {
  return faults.some((fault) => fault === name);
}

export function options({ name, flags, command }: Input): TestOptions {
  if (name !== "test" || !command[0]) {
    throw new AlgolError(
      "Usage: algol test [--fault NAME] [--asset CODE] [--rpc URL] [--horizon URL] [--timeout SECONDS] [--report FILE] [--json] -- COMMAND [ARGS...]",
    );
  }
  const { values } = parseArgs({
    args: flags,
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
  if (!selected.every(isFault)) throw new AlgolError(`Choose --fault from: ${faults.join(", ")}.`);
  return { ...values, timeout, selected, command, json: values.json ?? false };
}
