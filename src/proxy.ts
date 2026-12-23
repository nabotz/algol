import { once } from "node:events";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer, request as httpsRequest, type Server, type ServerOptions } from "node:https";
import { text } from "node:stream/consumers";
import { aborted } from "node:util";
import { AlgolError } from "./errors.js";
import { trialLog, type Api, type TrialLog } from "./events.js";
import { armFault, type FaultPolicy, type HorizonLookup, type ReplyAction } from "./faults.js";
import { horizonEnvelope, horizonProblem, horizonRefused, transactionHash } from "./horizon.js";
import { decode, type Submission } from "./ledger.js";
import { lookupHash, rpcAccepted, rpcCall } from "./rpc.js";
import { withTimeout } from "./stop.js";
import type { Testnet } from "./test.js";
import type { Fault } from "./verdict.js";

export type ProxyConfig = Testnet & { tls: ServerOptions };
export type TrialControl = Pick<TrialLog, "startRun" | "endRun"> & {
  signal: AbortSignal;
  disarm(): Promise<void>;
  close(): Promise<void>;
};

type Session = { config: ProxyConfig; log: TrialLog; fault: FaultPolicy };
type Exchange = {
  signal: AbortSignal;
  api: Api;
  url: URL;
  sync: boolean;
  run: number;
  log: TrialLog;
  fault: FaultPolicy;
};
type Reply = { status: number; type: string | null; body: string };

export async function startProxy(
  config: ProxyConfig,
  name: Fault,
  startLedger: number,
  timeout: number,
) {
  const { signal } = config;
  const log = trialLog();
  const fault = armFault(name, log, { network: config, startLedger, timeout });
  const session: Session = { config, log, fault };
  const active = new Set<Promise<void>>();

  function listener(api: Api) {
    return createServer(config.tls, (req, res) => {
      if (signal.aborted) return;
      const work = forward(session, api, req, res).catch(() => {
        // Cancellation must never look like a lost reply to a command that's still exiting.
        if (signal.aborted) return;
        log.evidence.problem ??= `The proxy could not observe a complete ${api} exchange; check the upstream server.`;
        res.destroy();
      });
      active.add(work);
      void work.finally(() => active.delete(work));
    });
  }

  async function disarm() {
    // Another submission may arrive while the previous batch is still waiting for the ledger.
    if (active.size) {
      const stopped = aborted(signal, active);
      while (active.size && !signal.aborted) await Promise.race([Promise.all(active), stopped]);
    }
    if (signal.aborted) return;
    session.fault.finish?.();
    session.fault = {};
  }

  const servers = [listener("rpc"), listener("horizon")];
  async function close() {
    for (const server of servers) server.close();
    await disarm();
    for (const server of servers) server.closeAllConnections();
  }
  try {
    const [rpcUrl, horizonUrl] = await Promise.all(servers.map(listen));
    const { submissions, evidence, events, startRun, endRun } = log;
    return {
      rpcUrl,
      horizonUrl,
      signal,
      submissions,
      evidence,
      events,
      startRun,
      endRun,
      disarm,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new AlgolError("Unable to bind the local proxy.");
  return `https://127.0.0.1:${address.port}`;
}

async function forward(
  { config, log, fault }: Session,
  api: Api,
  req: IncomingMessage,
  res: ServerResponse,
) {
  // A held reply can outlive the command that sent the request.
  const { run } = log.command;
  if (!req.url) throw new Error("Missing request URL.");
  const path = req.url.split("?", 1)[0];
  const url = api === "rpc" ? config.rpc.serverURL : new URL(`.${req.url}`, config.horizon);
  const sync = api === "horizon" && path === "/transactions";
  if (api === "horizon" && (req.method !== "POST" || (!sync && path !== "/transactions_async"))) {
    const hash = req.method === "GET" && transactionHash(path);
    const lookup = hash ? fault.horizonLookup?.(run, hash) : undefined;
    stream(req, res, url, lookup);
    return;
  }
  return exchange({ api, url, sync, run, log, fault, signal: config.signal }, req, res);
}

// Stream unrelated Horizon traffic, including event streams, without parsing it or waiting for EOF.
function stream(req: IncomingMessage, res: ServerResponse, url: URL, lookup?: HorizonLookup) {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const upstream = request(
    url,
    { method: req.method, headers: { ...req.headers, host: url.host } },
    (reply) => {
      const status = reply.statusCode;
      if (status === undefined) {
        res.destroy();
        return;
      }
      if (lookup?.(status)) {
        reply.resume();
        horizonProblem(res, 404);
        return;
      }
      res.writeHead(status, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on("error", () => res.destroy());
  res.once("close", () => upstream.destroy());
  req.pipe(upstream);
}

async function exchange(context: Exchange, req: IncomingMessage, res: ServerResponse) {
  const { api, url, log, signal } = context;
  const body = await text(req);
  signal.throwIfAborted();
  const call = api === "rpc" ? rpcCall(body) : undefined;
  const envelope = api === "rpc" ? call?.envelope : horizonEnvelope(body, url);
  const sub = envelope === undefined ? undefined : submission(context, envelope);
  if (sub === "cut") {
    res.destroy();
    return;
  }

  const reply = await post(context, body, req.headers["content-type"]).catch(() => {
    // The upstream may have received the transaction before the connection failed.
    if (sub) sub.needsLookup = true;
    else log.evidence.problem ??= "The proxy lost an RPC reply; check the upstream server.";
  });
  signal.throwIfAborted();
  if (!reply) {
    res.destroy();
    return;
  }
  if (!sub && call) lookupReply(context, call.params, reply);
  const held = sub && submissionReply(context, sub, reply);
  const action = held ? await held : "forward";
  if (!signal.aborted) deliver(res, reply, action);
}

function submission({ log, fault, run, api }: Exchange, envelope: string) {
  const { tx, hash } = decode(envelope);
  if (fault.beforeSubmit?.(run, api, hash) === "cut") return "cut";
  return log.submitted(run, api, hash, Number(tx.timeBounds?.maxTime ?? 0));
}

async function post(
  { api, url, sync, signal }: Exchange,
  body: string,
  contentType?: string,
): Promise<Reply> {
  const type =
    contentType ?? (api === "rpc" ? "application/json" : "application/x-www-form-urlencoded");
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": type },
    body,
    redirect: "manual",
    signal: withTimeout(signal, sync ? 60_000 : 15_000),
  });
  return {
    status: response.status,
    type: response.headers.get("content-type"),
    body: await response.text(),
  };
}

function submissionReply({ api, sync, fault, run }: Exchange, sub: Submission, reply: Reply) {
  const accepted =
    api === "rpc" ? rpcAccepted(reply.body) : !horizonRefused(reply.status, reply.body);
  // A refusal on a retry must not erase another attempt at the same hash.
  if (!accepted) return undefined;
  sub.needsLookup = true;
  return fault.accepted?.(run, sub, sync);
}

function lookupReply({ fault, run }: Exchange, params: unknown, reply: Reply) {
  if (reply.status !== 200 || !fault.rpcResult) return;
  const hash = lookupHash(params);
  if (hash) reply.body = fault.rpcResult(run, hash, reply.body) ?? reply.body;
}

function deliver(res: ServerResponse, reply: Reply, action: ReplyAction) {
  switch (action) {
    case "silent":
      return;
    case "cut":
      res.destroy();
      return;
    case "timeout":
      horizonProblem(res, 504);
      return;
    case "forward":
      if (reply.type) res.setHeader("content-type", reply.type);
      res.writeHead(reply.status);
      res.end(reply.body);
  }
}
