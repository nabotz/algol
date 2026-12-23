import type { ServerResponse } from "node:http";
import { xdr } from "@stellar/stellar-sdk";
import { AlgolError } from "./errors.js";
import { field } from "./json.js";

export function horizonNetwork(root: unknown) {
  const network = field(root, "network_passphrase");
  if (typeof network !== "string" || !network)
    throw new AlgolError("Horizon did not identify its network.");
  return network;
}

export function horizonEnvelope(body: string, url: URL) {
  const envelope = new URLSearchParams(body).get("tx") ?? url.searchParams.get("tx");
  if (envelope === null) throw new Error("Missing transaction envelope.");
  return envelope;
}

export function transactionHash(path: string) {
  return /^\/transactions\/([a-f0-9]{64})$/i.exec(path)?.[1].toLowerCase();
}

// Only a definite refusal rules out this attempt. A failed operation can still
// have consumed a sequence number in a ledger, even with an HTTP 400.
export function horizonRefused(status: number, body: string) {
  if (status !== 400) return false;
  try {
    const reply: unknown = JSON.parse(body);
    const codes = field(field(reply, "extras"), "result_codes");
    const code = field(codes, "transaction");
    if (typeof code === "string" && code.startsWith("tx_")) {
      return code !== "tx_failed" && code !== "tx_fee_bump_inner_failed";
    }
    // /transactions_async returns Core's result as XDR instead of result_codes.
    const error = field(reply, "error_result_xdr");
    if (typeof error === "string" && error) {
      const { result } = xdr.TransactionResult.fromXdr(error, "base64");
      return result.type !== "txFailed" && result.type !== "txFeeBumpInnerFailed";
    }
  } catch {
    // An unreadable error is not evidence of refusal.
  }
  return false;
}

const problems = {
  404: {
    type: "https://stellar.org/horizon-errors/not_found",
    title: "Resource Missing",
    status: 404,
    detail:
      "The resource at the url requested was not found.  This usually occurs for one of two reasons:  " +
      "The url requested is not valid, or no data in our database could be found with the parameters provided.",
  },
  504: {
    type: "https://stellar.org/horizon-errors/timeout",
    title: "Timeout",
    status: 504,
    detail:
      "Your request timed out before completing.  Please try your request again. If you are submitting " +
      "a transaction make sure you are sending exactly the same transaction (with the same sequence number).",
  },
};

export function horizonProblem(res: ServerResponse, status: 404 | 504) {
  res.writeHead(status, { "content-type": "application/problem+json; charset=utf-8" });
  res.end(JSON.stringify(problems[status]));
}
