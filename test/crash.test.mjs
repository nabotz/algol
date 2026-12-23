import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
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
import { amount, decode, inspect } from "../dist/ledger.js";
import { startProxy } from "../dist/proxy.js";
import { runApp } from "../dist/run.js";
import { judge } from "../dist/verdict.js";

const killed = { exitCode: null, timedOut: false, killed: true };
const paid = { exitCode: 0, timedOut: false };
const cert = await proxyCertificate();

function gone(pid) {
  try {
    process.kill(pid, 0); // Probe the test command without sending a signal.
    return false;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return true;
  }
}

async function trial(t, mode, asset = Asset.native()) {
  const dir = mkdtempSync(join(tmpdir(), "algol-crash-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name) => join(dir, name);
  writeFileSync(file("ca.pem"), cert.bundle);
  const payer = Keypair.random();
  const recipient = Keypair.random().publicKey();
  const payerKey = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: payer.xdrAccountId() }),
  );
  const before = { ledger: 1, sequence: 0n };
  const envelopes = [];
  const count = mode === "two" ? 2 : 1;
  for (let i = 0; i < count; i++) {
    const account = new Account(payer.publicKey(), String(i));
    const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: recipient, asset, amount }))
      .setTimeout(60)
      .build();
    envelopes.push(tx.toXdr());
  }

  const pending = [];
  const accepted = new Map();
  let refused = false;
  const upstream = createServer(async (req, res) => {
    const { transaction } = JSON.parse(await text(req)).params;
    const reply = (response, status) => response.end(JSON.stringify({ result: { status } }));
    if (mode === "refusal" && !refused) {
      refused = true;
      return reply(res, "TRY_AGAIN_LATER");
    }
    accepted.set(decode(transaction).hash, transaction);
    pending.push(res);
    if (pending.length < count) return;
    if (mode.startsWith("exit-")) {
      writeFileSync(file("received"), "");
      while (![...proxy.events.values()].some((event) => event.type === "run-ended"))
        await sleep(10);
    }
    // Release both acceptances together, before the proxy can react to either one.
    pending.forEach((response, i) => reply(response, i ? "DUPLICATE" : "PENDING"));
  }).listen(0, "127.0.0.1");
  t.after(() => upstream.close());
  await once(upstream, "listening");
  const landed = new Set();
  const rpc = {
    serverURL: new URL(`http://127.0.0.1:${upstream.address().port}`),
    async getTransaction(hash) {
      // Withhold the ledger until the first process is really gone, not just sent a signal.
      if (!accepted.has(hash) || !gone(Number(readFileSync(file("pid")))) || mode === "never") {
        return {
          status: "NOT_FOUND",
          oldestLedger: 1,
          latestLedger: 2,
          latestLedgerCloseTime: mode === "never" ? Math.floor(Date.now() / 1000) + 120 : 0,
        };
      }
      if (landed.size) await sleep(200); // The second acceptance lands in a later ledger.
      landed.add(hash);
      if (landed.size === count) writeFileSync(file("landed"), "");
      return {
        status: "SUCCESS",
        envelopeXdr: accepted.get(hash),
        latestLedger: 2,
        ledger: 2,
        createdAt: 1,
      };
    },
    async getLedgerEntries(key) {
      return {
        latestLedger: 2,
        entries: [{ key, val: { type: "account", value: { seqNum: BigInt(landed.size) } } }],
      };
    },
  };
  const timeout = mode === "hang" ? 2_000 : 5_000;
  const config = { rpc, tls: cert.tls, signal: new AbortController().signal };
  const proxy = await startProxy(config, "crash", before.ledger, timeout);
  const command = [process.execPath, "test/crash-app.mjs", mode, ...envelopes];
  const env = {
    ...process.env,
    NODE_EXTRA_CA_CERTS: file("ca.pem"),
    STATE_DIR: dir,
    STELLAR_RPC_URL: proxy.rpcUrl,
  };
  const runs = await runApp(proxy, command, env, timeout);
  const ledger = await inspect(
    config,
    { payer, recipient, payerKey, before, asset },
    proxy.submissions.values(),
    timeout,
  );
  const { faultHits, problem } = proxy.evidence;
  const decision = judge({
    fault: "crash",
    runs,
    faultHits,
    paid: ledger.paid,
    problem: problem ?? ledger.problem,
  });
  assert.equal(existsSync(file("reply")), false, "the app ran its response handler");
  const restart = existsSync(file("restart")) && readFileSync(file("restart"), "utf8");
  return {
    ...decision,
    runs,
    restart,
    faultHits,
    paid: ledger.paid,
    events: [...proxy.events.values()],
  };
}

test("a refusal gets through; the app then dies before landing and restarts only afterwards", async (t) => {
  const result = await trial(t, "refusal");
  assert.deepEqual(result.runs, [killed, paid]);
  assert.equal(result.restart, "after");
  assert.equal(result.verdict, "PASS", result.reason);
  assert.equal(result.events[1].count, 2);
});

for (const code of [0, 7]) {
  test(`the command exits ${code} before acceptance; keep its answer`, async (t) => {
    const result = await trial(t, `exit-${code}`);
    assert.deepEqual(result.runs, [{ exitCode: code, timedOut: false }, ...(code ? [paid] : [])]);
    assert.equal(result.restart, code ? "after" : false);
    assert.equal(
      result.events.some((event) => event.type === "app-killed"),
      false,
    );
    assert.equal(result.faultHits, 1);
    assert.equal(result.verdict, "PASS", result.reason);
  });
}

test("two simultaneous acceptances cause one kill and one hit, but both USDC payments count", async (t) => {
  const result = await trial(t, "two", new Asset("USDC", Keypair.random().publicKey()));
  assert.deepEqual(result.runs, [killed, paid]);
  assert.equal(result.restart, "after");
  assert.equal(result.faultHits, 1);
  assert.equal(result.paid, 2);
  assert.equal(result.verdict, "DOUBLE_PAID", result.reason);
  assert.deepEqual(
    result.events.map((event) => event.type),
    [
      "run-started",
      "submitted",
      "submitted",
      "app-killed",
      "run-ended",
      "run-started",
      "run-ended",
    ],
  );
});

test("an accepted transaction that never lands is UNKNOWN despite a successful restart", async (t) => {
  const result = await trial(t, "never");
  assert.deepEqual(result.runs, [killed, paid]);
  assert.equal(result.faultHits, 0);
  assert.equal(result.verdict, "UNKNOWN");
  assert.match(result.reason, /ledger/i);
});

test("a timeout on restart still makes the trial UNKNOWN", async (t) => {
  const result = await trial(t, "hang");
  assert.deepEqual(result.runs, [killed, { exitCode: null, timedOut: true }]);
  assert.equal(result.verdict, "UNKNOWN");
  assert.match(result.reason, /timed out/i);
});

test("a killed command need not close inherited output before restart", async (t) => {
  const result = await trial(t, "pipes");
  assert.deepEqual(result.runs, [killed, paid]);
  assert.equal(result.restart, "after");
});
