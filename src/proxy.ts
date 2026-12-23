import { once } from "node:events";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer, request as httpsRequest, type Server, type ServerOptions } from "node:https";
import { text } from "node:stream/consumers";
import type { rpc } from "@stellar/stellar-sdk";
import { AlgolError } from "./errors.js";
import { horizonProblem, horizonRefused } from "./horizon.js";
import { decode, resolveSubmission, type Submission } from "./ledger.js";
import type { Fault, Run } from "./verdict.js";

type Observation =
  | { type: "run-started" }
  | ({ type: "run-ended" } & Run)
  | { type: "submitted" | "not-sent"; api: "rpc" | "horizon"; hash: string }
  | { type: "reply-lost" | "status-hidden" | "app-killed"; hash: string };
export type TrialEvent = Observation & { at: string; run: number; count?: number };

export type ProxyConfig = { rpc: rpc.Server; horizon: URL; tls: ServerOptions };
export type TrialControl = {
  startRun(stop?: () => boolean): void;
  endRun(result: Run): void;
  disarm(): Promise<void>;
  close(): Promise<void>;
};

async function post(url: URL, body: string, contentType: string, timeout: number) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(timeout),
  });
  return {
    status: response.status,
    type: response.headers.get("content-type"),
    body: await response.text(),
  };
}

export async function startProxy(
  { rpc, horizon, tls }: ProxyConfig,
  fault: Fault,
  startLedger: number,
  timeout: number,
) {
  const submissions = new Map<string, Submission>();
  const active = new Set<Promise<void>>();
  const evidence = { faultHits: 0, problem: undefined as string | undefined };
  const events = new Map<string, TrialEvent>();
  let currentRun = 0;
  let stopApp: (() => boolean) | undefined;
  let timedOut = false;
  let crash: { accepted: Set<Submission>; missing?: string } | undefined;

  function record(run: number, event: Observation) {
    const key = `${run}:${event.type}:${"hash" in event ? event.hash : ""}`;
    const first = events.get(key);
    if (first) first.count = (first.count ?? 1) + 1;
    else events.set(key, { at: new Date().toISOString(), run, ...event });
  }

  function startRun(stop?: () => boolean) {
    stopApp = stop;
    record(++currentRun, { type: "run-started" });
  }

  function endRun(result: Run) {
    stopApp = undefined;
    timedOut = result.timedOut;
    record(currentRun, { type: "run-ended", ...result });
  }

  // Stream unrelated Horizon traffic, including event streams, without parsing it.
  function passThrough(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    path: string,
    run: number,
  ) {
    const hash = /^\/transactions\/([a-f0-9]{64})$/i.exec(path)?.[1].toLowerCase();
    const hide = fault === "hide-status" && req.method === "GET" && hash && submissions.has(hash);
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const upstream = request(
      url,
      { method: req.method, headers: { ...req.headers, host: url.host } },
      (reply) => {
        if (hide && reply.statusCode === 200) {
          reply.resume();
          record(run, { type: "status-hidden", hash });
          evidence.faultHits++;
          horizonProblem(res, 404);
          return;
        }
        res.writeHead(reply.statusCode!, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    res.once("close", () => upstream.destroy());
    req.pipe(upstream);
  }

  async function forward(api: "rpc" | "horizon", req: IncomingMessage, res: ServerResponse) {
    // A held reply can outlive the command that sent the request.
    const run = currentRun;
    const path = req.url!.split("?", 1)[0];
    const url = api === "rpc" ? rpc.serverURL : new URL(`.${req.url}`, horizon);
    const sync = api === "horizon" && path === "/transactions";
    if (api === "horizon" && (req.method !== "POST" || (!sync && path !== "/transactions_async"))) {
      return passThrough(req, res, url, path, run);
    }

    const body = await text(req);
    const call = api === "rpc" ? JSON.parse(body) : undefined;
    let sub: Submission | undefined;
    if (api === "horizon" || call.method === "sendTransaction") {
      const envelope =
        api === "rpc"
          ? call.params.transaction
          : (new URLSearchParams(body).get("tx") ?? url.searchParams.get("tx"));
      const { tx, hash } = decode(envelope);
      if (fault === "drop-before") {
        record(run, { type: "not-sent", api, hash });
        evidence.faultHits++;
        res.destroy();
        return;
      }
      record(run, { type: "submitted", api, hash });
      sub = submissions.get(hash);
      if (!sub) {
        sub = { hash, maxTime: Number(tx.timeBounds?.maxTime ?? 0), needsLookup: false };
        submissions.set(hash, sub);
      }
    }

    const type =
      req.headers["content-type"] ??
      (api === "rpc" ? "application/json" : "application/x-www-form-urlencoded");
    const reply = await post(url, body, type, sync ? 60_000 : 15_000).catch(() => undefined);
    if (!reply) {
      // The upstream may have received the transaction before the connection failed.
      if (sub) sub.needsLookup = true;
      else evidence.problem ??= "The proxy lost an RPC reply; check the upstream server.";
      res.destroy();
      return;
    }
    if (sub) {
      const pending =
        api === "rpc"
          ? ["PENDING", "DUPLICATE"].includes(JSON.parse(reply.body).result?.status)
          : !horizonRefused(reply.status, reply.body);
      // A refusal on a retry must not erase another attempt at the same hash.
      if (pending) sub.needsLookup = true;
      if (
        pending &&
        (fault === "crash" || fault === "drop-send" || (fault === "hide-status" && sync))
      ) {
        const deadline = Date.now() + Math.min(timeout, 30_000);
        if (fault === "crash") {
          if (!crash) {
            crash = { accepted: new Set() };
            if (stopApp?.()) record(run, { type: "app-killed", hash: sub.hash });
          }
          // Never write or cut an accepted reply: even a socket error could run the app's catch block.
          if (!crash.accepted.has(sub)) {
            crash.accepted.add(sub);
            const receipt = await resolveSubmission(rpc, sub, startLedger, deadline).catch(
              () => undefined,
            );
            if (!receipt || receipt.status === "NOT_FOUND" || Date.now() > deadline)
              crash.missing = sub.hash;
          }
          return;
        }
        const receipt = await resolveSubmission(rpc, sub, startLedger, deadline);
        if (receipt && receipt.status !== "NOT_FOUND") {
          // The held reply is lost even if the client hung up while we waited.
          record(run, { type: "reply-lost", hash: sub.hash });
          evidence.faultHits++;
          if (fault === "drop-send") res.destroy();
          else horizonProblem(res, 504);
          return;
        }
      }
    } else if (
      reply.status === 200 &&
      fault === "hide-status" &&
      call.method === "getTransaction" &&
      submissions.has(call.params.hash)
    ) {
      const { id, result } = JSON.parse(reply.body);
      if (result && result.status !== "NOT_FOUND") {
        record(run, { type: "status-hidden", hash: call.params.hash });
        const { latestLedger, latestLedgerCloseTime, oldestLedger, oldestLedgerCloseTime } = result;
        reply.body = JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            status: "NOT_FOUND",
            txHash: call.params.hash,
            latestLedger,
            latestLedgerCloseTime,
            oldestLedger,
            oldestLedgerCloseTime,
          },
        });
        evidence.faultHits++;
      }
    }
    if (reply.type) res.setHeader("content-type", reply.type);
    res.writeHead(reply.status);
    res.end(reply.body);
  }

  function listener(api: "rpc" | "horizon") {
    return createServer(tls, (req, res) => {
      const work = forward(api, req, res).catch(() => {
        evidence.problem ??= `The proxy could not observe a complete ${api} exchange; check the upstream server.`;
        res.destroy();
      });
      active.add(work);
      work.finally(() => active.delete(work));
    });
  }

  async function listen(server: Server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new AlgolError("Unable to bind the local proxy.");
    return `https://127.0.0.1:${address.port}`;
  }

  async function disarm() {
    while (active.size) await Promise.all(active);
    if (fault === "crash" && crash) {
      if (timedOut)
        evidence.problem =
          "The command did not stop in time after Stellar accepted the transaction.";
      else if (crash.missing)
        evidence.problem = `Could not confirm that ${crash.missing} reached a ledger in time.`;
      else evidence.faultHits = 1;
    }
    fault = "none";
  }

  const servers = [listener("rpc"), listener("horizon")];
  async function close() {
    for (const server of servers) server.close();
    await disarm();
    for (const server of servers) server.closeAllConnections();
  }
  try {
    const [rpcUrl, horizonUrl] = await Promise.all(servers.map(listen));
    return { rpcUrl, horizonUrl, submissions, evidence, events, startRun, endRun, disarm, close };
  } catch (error) {
    await close();
    throw error;
  }
}
