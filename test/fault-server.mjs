import { once } from "node:events";
import { createServer } from "node:http";
import { request } from "node:https";
import { text } from "node:stream/consumers";
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { proxyCertificate } from "../dist/certificate.js";
import { amount, inspect } from "../dist/ledger.js";
import { startProxy } from "../dist/proxy.js";

const { tls } = await proxyCertificate();
const payer = Keypair.random();
const recipient = Keypair.random().publicKey();
const asset = Asset.native();
const payerKey = xdr.LedgerKey.account(
  new xdr.LedgerKeyAccount({ accountId: payer.xdrAccountId() }),
);
const before = { ledger: 10, sequence: 0n };

function payment(sequence) {
  const account = new Account(payer.publicKey(), String(sequence));
  const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: recipient, asset, amount }))
    .setTimeout(60)
    .build();
  return {
    hash: Buffer.from(tx.hash()).toString("hex"),
    envelope: tx.toXdr(),
    maxTime: Number(tx.timeBounds.maxTime),
  };
}

export const a = payment(0);
export const b = payment(1);
export const failed = { exitCode: 1, timedOut: false };
export const json = (value, status = 200) => ({
  status,
  type: "application/json",
  body: JSON.stringify(value),
});
export const pending = json({ result: { status: "PENDING" } });
export const accepted = {
  rpc: pending,
  horizon: json({ successful: true }),
  async: json({ tx_status: "PENDING" }, 201),
};

export function landed(tx, status = "SUCCESS") {
  return { status, envelopeXdr: tx.envelope, ledger: 11, latestLedger: 11, createdAt: 123 };
}

// Hold a particular reply until the test has observed both sides of the race.
export function gate() {
  const entered = Promise.withResolvers();
  const reply = Promise.withResolvers();
  return {
    started: entered.promise,
    hold(value) {
      entered.resolve(value);
      return reply.promise;
    },
    release: reply.resolve,
  };
}

function open(url, body, headers) {
  const response = Promise.withResolvers();
  const req = request(
    url,
    {
      method: body === undefined ? "GET" : "POST",
      agent: false,
      ca: tls.cert,
      headers,
    },
    response.resolve,
  );
  req.on("error", (error) => {
    if (error.code === "ECONNRESET") response.resolve(null);
    else response.reject(error);
  });
  req.end(body);
  return { req, response: response.promise };
}

async function read({ response }) {
  const reply = await response;
  if (!reply) return null;
  return { status: reply.statusCode, type: reply.headers["content-type"], body: await text(reply) };
}

export async function trial(
  t,
  fault,
  { timeout = 5_000, stop, signal = new AbortController().signal } = {},
) {
  const upstream = {
    requests: [],
    lookups: [],
    answer: () => pending,
    lookup: (hash) => landed(hash === a.hash ? a : b),
  };
  const server = createServer(async (req, res) => {
    const incoming = {
      method: req.method,
      url: req.url,
      body: await text(req),
      headers: req.headers,
    };
    upstream.requests.push(incoming);
    const reply = await upstream.answer(incoming, res);
    if (reply === null) res.destroy();
    else if (reply) res.writeHead(reply.status, { "content-type": reply.type }).end(reply.body);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const horizon = new URL(`http://127.0.0.1:${server.address().port}`);
  const confirmed = new Set();
  const rpc = {
    serverURL: horizon,
    async getTransaction(hash) {
      upstream.lookups.push(hash);
      const result = await upstream.lookup(hash);
      if (result.status !== "NOT_FOUND") confirmed.add(hash);
      return result;
    },
    async getLedgerEntries(key) {
      const value = { seqNum: BigInt(confirmed.size) };
      return { latestLedger: 11, entries: [{ key, val: { type: "account", value } }] };
    },
  };
  const config = { rpc, horizon, tls, signal };
  const proxy = await startProxy(config, fault, before.ledger, timeout);
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await proxy.close();
  });
  proxy.startRun(stop);

  const horizonRequest = (path, body, headers) => open(proxy.horizonUrl + path, body, headers);
  const rpcRequest = (method, params) => open(proxy.rpcUrl, JSON.stringify({ method, params }));
  function submit(api, tx) {
    if (api === "rpc") return rpcRequest("sendTransaction", { transaction: tx.envelope });
    const form = new URLSearchParams({ tx: tx.envelope }).toString();
    return api === "async"
      ? horizonRequest(`/transactions_async?${form}`, "")
      : horizonRequest("/transactions", form);
  }
  return {
    proxy,
    upstream,
    submit,
    send: (api, tx = a) => read(submit(api, tx)),
    rpc: (method, params) => read(rpcRequest(method, params)),
    horizon: (path, body, headers) => read(horizonRequest(path, body, headers)),
    horizonRequest,
    events: () => [...proxy.events.values()],
    inspect: () =>
      inspect(
        config,
        { payer, recipient, asset, payerKey, before },
        proxy.submissions.values(),
        timeout,
      ),
  };
}
