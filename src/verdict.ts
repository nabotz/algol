export const faults = ["none", "drop-before", "drop-send", "hide-status"] as const;
export type Fault = (typeof faults)[number];
export type Run = { exitCode: number | null; timedOut: boolean };

export const exitCodes = {
  UNKNOWN: 2,
  DOUBLE_PAID: 1,
  FALSE_FAILURE: 1,
  FALSE_SUCCESS: 1,
  NOT_PAID: 0,
  PASS: 0,
};

type Evidence = {
  fault: Fault;
  faultHits: number;
  runs: Run[];
  paid: number;
  problem?: string;
};

export function judge({ fault, faultHits, runs, paid, problem }: Evidence): {
  verdict: keyof typeof exitCodes;
  reason: string;
} {
  const last = runs.at(-1)!;
  if (last.exitCode === null) {
    return { verdict: "UNKNOWN", reason: last.timedOut
      ? "The command timed out; check for a hang or increase --timeout."
      : "The command could not start or was killed; check the command and its logs." };
  }
  if (problem) return { verdict: "UNKNOWN", reason: problem };
  if (fault !== "none" && !faultHits) {
    return { verdict: "UNKNOWN", reason: `${fault} never took effect; check that the app uses STELLAR_RPC_URL or STELLAR_HORIZON_URL.` };
  }
  if (paid > 1) return { verdict: "DOUBLE_PAID", reason: "Multiple payments landed; reuse the signed transaction on retry." };
  if (paid === 1) {
    return last.exitCode === 0
      ? { verdict: "PASS", reason: "The app reported success and exactly one payment landed." }
      : { verdict: "FALSE_FAILURE", reason: "Payment landed; check the saved hash before reporting failure." };
  }
  return last.exitCode === 0
    ? { verdict: "FALSE_SUCCESS", reason: "No payment landed; wait for ledger confirmation before reporting success." }
    : { verdict: "NOT_PAID", reason: "The app reported failure and no payment landed; review its retry policy." };
}
