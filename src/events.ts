import type { Submission } from "./ledger.js";
import type { Run } from "./verdict.js";

export type Api = "rpc" | "horizon";
type Observation =
  | { type: "run-started" }
  | ({ type: "run-ended" } & Run)
  | { type: "submitted" | "not-sent"; api: Api; hash: string }
  | { type: "reply-lost" | "status-hidden" | "app-killed"; hash: string };
export type TrialEvent = Observation & { at: string; run: number; count?: number };
export type TrialLog = {
  events: Map<string, TrialEvent>;
  submissions: Map<string, Submission>;
  evidence: { faultHits: number; problem?: string };
  command: { run: number; stop?: () => boolean; timedOut: boolean };
  startRun: (stop?: () => boolean) => void;
  endRun: (result: Run) => void;
  record: (run: number, event: Observation) => void;
  submitted: (run: number, api: Api, hash: string, maxTime: number) => Submission;
};

export function trialLog(): TrialLog {
  const events = new Map<string, TrialEvent>();
  const submissions = new Map<string, Submission>();
  const evidence: TrialLog["evidence"] = { faultHits: 0, problem: undefined };
  const command: TrialLog["command"] = { run: 0, timedOut: false };

  function record(run: number, event: Observation) {
    const key = `${run}:${event.type}:${"hash" in event ? event.hash : ""}`;
    const first = events.get(key);
    if (first) first.count = (first.count ?? 1) + 1;
    else events.set(key, { at: new Date().toISOString(), run, ...event });
  }

  function startRun(stop?: () => boolean) {
    command.stop = stop;
    record(++command.run, { type: "run-started" });
  }

  function endRun(result: Run) {
    command.stop = undefined;
    command.timedOut = result.timedOut;
    record(command.run, { type: "run-ended", ...result });
  }

  function submitted(run: number, api: Api, hash: string, maxTime: number) {
    record(run, { type: "submitted", api, hash });
    // The first send fixes payment order. Retries share its ledger evidence, even across APIs.
    let sub = submissions.get(hash);
    if (!sub) {
      sub = { hash, maxTime, needsLookup: false };
      submissions.set(hash, sub);
    }
    return sub;
  }

  return { events, submissions, evidence, command, startRun, endRun, record, submitted };
}
