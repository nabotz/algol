import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import type { rpc } from "@stellar/stellar-sdk";
import { decode, resolveSubmission, type Submission } from "./ledger.js";
import type { Fault } from "./verdict.js";

export async function startProxy(upstream: rpc.Server, fault: Fault, startLedger: number, timeout: number) {
  const submissions = new Map<string, Submission>();
  const active = new Set<Promise<void>>();
  const evidence = { faultHits: 0, problem: undefined as string | undefined };

  async function forward(req: IncomingMessage, res: ServerResponse) {
    const body = await text(req);
    const { method, params } = JSON.parse(body);
    let sub: Submission | undefined;
    if (method === "sendTransaction") {
      if (fault === "drop-before") {
        evidence.faultHits++;
        res.destroy();
        return;
      }
      const { tx, hash } = decode(params.transaction);
      sub = submissions.get(hash);
      if (!sub) {
        sub = { hash, maxTime: Number(tx.timeBounds?.maxTime ?? 0), accepted: false };
        submissions.set(hash, sub);
      }
    }

    const response = await fetch(upstream.serverURL, {
      method: "POST", headers: { "content-type": "application/json" }, body,
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    let reply = await response.text();
    if (response.ok && sub) {
      const { result } = JSON.parse(reply);
      if (result?.status === "PENDING" || result?.status === "DUPLICATE") {
        sub.accepted = true;
        if (fault === "drop-send") {
          const deadline = Date.now() + Math.min(timeout, 30_000);
          const receipt = await resolveSubmission(upstream, sub, startLedger, deadline);
          if (receipt && receipt.status !== "NOT_FOUND") {
            // The held reply is lost even if the client hung up while we waited.
            evidence.faultHits++;
            res.destroy();
            return;
          }
        }
      }
    } else if (response.ok && fault === "hide-status" && method === "getTransaction" && submissions.has(params.hash)) {
      const { id, result } = JSON.parse(reply);
      if (result && result.status !== "NOT_FOUND") {
        const { latestLedger, latestLedgerCloseTime, oldestLedger, oldestLedgerCloseTime } = result;
        reply = JSON.stringify({ jsonrpc: "2.0", id, result: {
          status: "NOT_FOUND", txHash: params.hash, latestLedger, latestLedgerCloseTime, oldestLedger, oldestLedgerCloseTime,
        } });
        evidence.faultHits++;
      }
    }
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(reply);
  }

  const server = createServer((req, res) => {
    const work = forward(req, res).catch(() => {
      evidence.problem = "The proxy could not observe a complete RPC exchange; check the upstream server.";
      res.destroy();
    });
    active.add(work);
    work.finally(() => active.delete(work));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to bind the RPC proxy.");

  async function disarm() {
    while (active.size) await Promise.all(active);
    fault = "none";
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    submissions,
    evidence,
    disarm,
    async close() {
      server.close();
      await disarm();
      server.closeAllConnections();
    },
  };
}
