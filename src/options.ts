import { parseArgs } from "node:util";
import { AlgolError } from "./errors.js";
import { faults, type Fault } from "./verdict.js";

export function options(args: string[]) {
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
