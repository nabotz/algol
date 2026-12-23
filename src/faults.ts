import { rpc } from "@stellar/stellar-sdk";
import type { Api, TrialLog } from "./events.js";
import { resolveSubmission, type Submission } from "./ledger.js";
import { notFound } from "./rpc.js";
import type { Testnet } from "./test.js";
import type { Fault } from "./verdict.js";

export type ReplyAction = "forward" | "cut" | "timeout" | "silent";
export type HorizonLookup = (status: number) => boolean;
export type FaultPolicy = {
  // After decoding a submission, before forwarding it to Stellar.
  beforeSubmit?: (run: number, api: Api, hash: string) => "cut";
  // When the submission counts as accepted, before the app gets a reply.
  accepted?: (run: number, sub: Submission, sync: boolean) => Promise<ReplyAction> | undefined;
  // Before a Horizon lookup goes out; the returned function runs when the HTTP status arrives.
  horizonLookup?: (run: number, hash: string) => HorizonLookup | undefined;
  // When an RPC getTransaction reply arrives with HTTP 200, not when the lookup starts.
  rpcResult?: (run: number, hash: string, body: string) => string | undefined;
  // Once at disarm, after submissions and RPC calls finish, without waiting for Horizon streams.
  finish?: () => void;
};

type Ledger = { network: Testnet; startLedger: number; timeout: number };
const { NOT_FOUND } = rpc.Api.GetTransactionStatus;

export function armFault(name: Fault, log: TrialLog, ledger: Ledger): FaultPolicy {
  const { record, evidence, submissions } = log;

  async function loseReply(
    run: number,
    sub: Submission,
    action: "cut" | "timeout",
  ): Promise<ReplyAction> {
    const deadline = Date.now() + Math.min(ledger.timeout, 30_000);
    const receipt = await resolveSubmission(ledger.network, sub, ledger.startLedger, deadline);
    if (!receipt || receipt.status === NOT_FOUND) return "forward";
    // The held reply is lost even if the client hung up while we waited.
    record(run, { type: "reply-lost", hash: sub.hash });
    evidence.faultHits++;
    return action;
  }

  switch (name) {
    case "none":
      return {};
    case "drop-before":
      return {
        beforeSubmit(run, api, hash) {
          record(run, { type: "not-sent", api, hash });
          evidence.faultHits++;
          return "cut";
        },
      };
    case "drop-send":
      return { accepted: (run, sub) => loseReply(run, sub, "cut") };
    case "hide-status":
      return {
        accepted: (run, sub, sync) => (sync ? loseReply(run, sub, "timeout") : undefined),
        // Horizon streams outlive disarm. Capture the run and eligibility before forwarding.
        horizonLookup(run, hash) {
          if (!submissions.has(hash)) return undefined;
          return (status) => {
            if (status !== 200) return false;
            record(run, { type: "status-hidden", hash });
            evidence.faultHits++;
            return true;
          };
        },
        // RPC waits for the answer: the app may have submitted the hash in the meantime.
        rpcResult(run, hash, body) {
          if (!submissions.has(hash)) return undefined;
          const hidden = notFound(body, hash);
          if (hidden) {
            record(run, { type: "status-hidden", hash });
            evidence.faultHits++;
          }
          return hidden;
        },
      };
    case "crash":
      return crash(log, ledger);
  }
}

function crash({ record, command, evidence }: TrialLog, ledger: Ledger): FaultPolicy {
  let accepted: Set<Submission> | undefined;
  let missing: string | undefined;
  return {
    async accepted(run, sub): Promise<"silent"> {
      const deadline = Date.now() + Math.min(ledger.timeout, 30_000);
      if (!accepted) {
        accepted = new Set();
        if (command.stop?.()) record(run, { type: "app-killed", hash: sub.hash });
      }
      // Never write or cut an accepted reply: even a socket error could run the app's catch block.
      if (accepted.has(sub)) return "silent";
      accepted.add(sub);
      const receipt = await resolveSubmission(
        ledger.network,
        sub,
        ledger.startLedger,
        deadline,
      ).catch(() => undefined);
      if (!receipt || receipt.status === NOT_FOUND || Date.now() > deadline) missing = sub.hash;
      return "silent";
    },
    finish() {
      if (!accepted) return;
      if (command.timedOut)
        evidence.problem =
          "The command did not stop in time after Stellar accepted the transaction.";
      else if (missing)
        evidence.problem = `Could not confirm that ${missing} reached a ledger in time.`;
      else evidence.faultHits = 1;
    },
  };
}
