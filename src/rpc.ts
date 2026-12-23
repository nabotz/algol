import { field, isObject } from "./json.js";

function message(body: string) {
  const value: unknown = JSON.parse(body);
  if (value === null) throw new Error("Missing RPC message.");
  return isObject(value) ? value : undefined;
}

export function rpcCall(body: string) {
  const call = message(body);
  if (call?.method === "sendTransaction") {
    const envelope = field(call.params, "transaction");
    if (typeof envelope !== "string") throw new Error("Missing transaction envelope.");
    return { envelope };
  }
  if (call?.method === "getTransaction") return { params: call.params };
  return undefined;
}

export function rpcAccepted(body: string) {
  const status = field(message(body)?.result, "status");
  return status === "PENDING" || status === "DUPLICATE";
}

export function lookupHash(params: unknown) {
  if (params === null || params === undefined) throw new Error("Missing RPC lookup parameters.");
  const hash = field(params, "hash");
  return typeof hash === "string" ? hash : undefined;
}

export function notFound(body: string, hash: string) {
  const reply = message(body);
  if (!reply) return undefined;
  const { result } = reply;
  if (!result || field(result, "status") === "NOT_FOUND") return undefined;
  // Echo the server's id and history bounds, not the receipt we're hiding.
  return JSON.stringify({
    jsonrpc: "2.0",
    id: reply.id,
    result: {
      status: "NOT_FOUND",
      txHash: hash,
      latestLedger: field(result, "latestLedger"),
      latestLedgerCloseTime: field(result, "latestLedgerCloseTime"),
      oldestLedger: field(result, "oldestLedger"),
      oldestLedgerCloseTime: field(result, "oldestLedgerCloseTime"),
    },
  });
}
