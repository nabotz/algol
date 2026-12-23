export const faults = ["none", "drop-before", "drop-send", "hide-status", "crash"] as const;
export type Fault = (typeof faults)[number];
export type Run = { exitCode: number | null; timedOut: boolean; killed?: true };

export type Verdict =
  "UNKNOWN" | "DOUBLE_PAID" | "FALSE_FAILURE" | "FALSE_SUCCESS" | "NOT_PAID" | "PASS";

export function trialExitCode(fault: Fault, verdict: Verdict) {
  switch (verdict) {
    case "UNKNOWN":
      return 2;
    case "DOUBLE_PAID":
    case "FALSE_FAILURE":
    case "FALSE_SUCCESS":
      return 1;
    case "NOT_PAID":
      return fault === "none" ? 2 : 0;
    case "PASS":
      return 0;
  }
}

type Evidence = {
  fault: Fault;
  faultHits: number;
  runs: Run[];
  paid: number;
  problem?: string;
};

function missingEvidence({ fault, faultHits, problem }: Evidence, last: Run) {
  if (last.exitCode === null) {
    if (fault === "crash" && !faultHits && problem) return problem;
    return last.timedOut
      ? "The command timed out; check for a hang or increase --timeout."
      : "The command could not start or was killed; check the command and its logs.";
  }
  if (problem) return problem;
  if (fault !== "none" && !faultHits)
    return `${fault} never took effect; check that the app uses STELLAR_RPC_URL or STELLAR_HORIZON_URL.`;
  return undefined;
}

export function judge(evidence: Evidence): { verdict: Verdict; reason: string } {
  const { fault, runs, paid } = evidence;
  const last = runs[runs.length - 1];
  const missing = missingEvidence(evidence, last);
  if (missing) return { verdict: "UNKNOWN", reason: missing };
  if (paid > 1)
    return {
      verdict: "DOUBLE_PAID",
      reason:
        fault === "crash"
          ? "Multiple payments landed; save the signed transaction before sending it and reuse it after a restart."
          : "Multiple payments landed; reuse the signed transaction on retry.",
    };
  if (paid === 1) {
    return last.exitCode === 0
      ? { verdict: "PASS", reason: "The app reported success and exactly one payment landed." }
      : {
          verdict: "FALSE_FAILURE",
          reason: "Payment landed; check the saved hash before reporting failure.",
        };
  }
  if (last.exitCode === 0) {
    return {
      verdict: "FALSE_SUCCESS",
      reason: "No payment landed; wait for ledger confirmation before reporting success.",
    };
  }
  return {
    verdict: "NOT_PAID",
    reason:
      fault === "none"
        ? "The app did not pay even without a fault. Fix the setup first: check the command, asset, server addresses and certificate."
        : "The app reported failure and no payment landed; review its retry policy.",
  };
}
