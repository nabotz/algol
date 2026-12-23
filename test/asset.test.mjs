import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { setup, snapshot } from "../dist/accounts.js";
import { AlgolError } from "../dist/errors.js";
import { amount, inspect } from "../dist/ledger.js";
import { judge } from "../dist/verdict.js";

const horizon = new URL("https://horizon.invalid/");
const network = (rpc) => ({ rpc, horizon, signal: new AbortController().signal });

function accounts(keys, latestLedger, seqNum) {
  const entries = keys.map((key) => ({ key, val: { type: "account", value: { seqNum } } }));
  return { latestLedger, entries };
}

test("a matching payment next to the same code from another issuer is UNKNOWN", async () => {
  const payer = Keypair.random();
  const payerKey = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: payer.xdrAccountId() }),
  );
  const recipient = Keypair.random().publicKey();
  const asset = new Asset("USDC", Keypair.random().publicKey());
  const other = new Asset("USDC", payer.publicKey());
  const tx = new TransactionBuilder(new Account(payer.publicKey(), "10"), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({ asset, destination: recipient, amount }))
    .addOperation(Operation.payment({ asset: other, destination: recipient, amount }))
    .setTimeout(60)
    .build();
  tx.sign(payer);
  const hash = Buffer.from(tx.hash()).toString("hex");
  const server = {
    async getTransaction() {
      return {
        status: "SUCCESS",
        envelopeXdr: tx.toEnvelope(),
        createdAt: 123,
        ledger: 42,
        latestLedger: 42,
      };
    },
    async getLedgerEntries(...keys) {
      return accounts(keys, 42, 11n);
    },
  };
  const before = { ledger: 40, sequence: 10n };
  const evidence = await inspect(
    network(server),
    { payer, payerKey, recipient, asset, before },
    [{ hash, needsLookup: true }],
    5_000,
  );
  const result = judge({
    ...evidence,
    fault: "none",
    faultHits: 0,
    runs: [{ exitCode: 0, timedOut: false }],
  });
  assert.equal(result.verdict, "UNKNOWN");
  assert.deepEqual(evidence.txHashes, [hash]);
  assert.match(result.reason, /one payment of 10\.0000000 USDC from the payer/);
  assert.match(result.reason, /type, asset and amount.*STELLAR_ASSET_ISSUER/);
});

function fundLocally(t, history = () => Response.json({ history_latest_ledger: 42 })) {
  const funded = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.href === horizon.href) return history();
    funded.push(url.searchParams.get("addr"));
    return new Response();
  });
  return funded;
}

test("an account read can fail between a stale snapshot and the required ledger", async () => {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.random().xdrAccountId() }),
  );
  let reads = 0;
  const server = {
    async getLedgerEntries(...keys) {
      if (++reads === 1) return accounts(keys, 41, 10n);
      if (reads === 2) throw new Error("reply lost");
      return accounts(keys, 42, 11n);
    },
  };
  assert.deepEqual(await snapshot(network(server), key, 42), { ledger: 42, sequence: 11n });
});

test("setup waits for Horizon history through lag, a lost reply and an HTTP error", async (t) => {
  let reads = 0;
  fundLocally(t, () => {
    if (++reads === 1) return Response.json({ history_latest_ledger: 41 });
    if (reads === 2) throw new Error("reply lost");
    if (reads === 3) return new Response(null, { status: 503 });
    return Response.json({ history_latest_ledger: 42 });
  });
  let envelopeXdr;
  const server = {
    async getLedgerEntries(...keys) {
      return accounts(keys, envelopeXdr ? 42 : 40, 10n);
    },
    async sendTransaction(tx) {
      envelopeXdr = tx.toEnvelope();
      return { status: "PENDING" };
    },
    async getTransaction() {
      return { status: "SUCCESS", ledger: 42, envelopeXdr };
    },
  };
  const { before } = await setup(network(server), "USDC");
  assert.equal(reads, 4);
  assert.equal(before.ledger, 42);
});

test("an unreadable final snapshot names the missing evidence at the deadline", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const server = {
    async getLedgerEntries() {
      now += 30_000;
      throw new Error("lost reply");
    },
  };
  const payer = Keypair.random();
  const evidence = await inspect(
    network(server),
    { payer, before: { ledger: 42, sequence: 10n } },
    [],
    5_000,
  );
  assert.match(evidence.problem, /RPC.*accounts.*ledger 42.*in time/);
});

test("a lost setup reply and a refused resend still confirm the original signed transaction", async (t) => {
  const funded = fundLocally(t);
  const envelopes = [];
  const lookups = [];
  const server = {
    async getLedgerEntries(...keys) {
      return envelopes.length ? accounts(keys, 42, 10n) : accounts(keys, 40, 20n);
    },
    async sendTransaction(tx) {
      envelopes.push(tx.toXdr());
      if (envelopes.length === 1) throw new Error("reply lost");
      return { status: "ERROR", errorResult: { result: { type: "txBadSeq" } } };
    },
    async getTransaction(hash) {
      lookups.push(hash);
      if (lookups.length === 2) throw new Error("lookup lost");
      if (envelopes.length === 1) return { status: "NOT_FOUND", latestLedgerCloseTime: 123 };
      return {
        status: "SUCCESS",
        ledger: 42,
        envelopeXdr: xdr.TransactionEnvelope.fromXdr(envelopes[0], "base64"),
      };
    },
  };
  const { asset, payer, recipient, before } = await setup(network(server), "USDC");
  assert.deepEqual(new Set(funded), new Set([payer.publicKey(), recipient, asset.issuer]));
  assert.deepEqual(before, { ledger: 42, sequence: 10n });
  assert.equal(envelopes.length, 2);
  assert.equal(envelopes[0], envelopes[1]);
  const tx = TransactionBuilder.fromXdr(envelopes[0], Networks.TESTNET);
  assert.deepEqual(new Set(lookups), new Set([Buffer.from(tx.hash()).toString("hex")]));
  assert.ok(lookups.length >= 2);
  assert.equal(tx.source, asset.issuer);
  assert.equal(tx.signatures.length, 3);
  assert.deepEqual(
    tx.operations.map((op) => [
      op.type,
      op.source ?? tx.source,
      (op.type === "changeTrust" ? op.line : op.asset).toString(),
    ]),
    [
      ["changeTrust", payer.publicKey(), asset.toString()],
      ["changeTrust", recipient, asset.toString()],
      ["payment", asset.issuer, asset.toString()],
    ],
  );
  assert.equal(tx.operations[2].destination, payer.publicKey());
  assert.equal(tx.operations[2].amount, "10000.0000000");
});

for (const [outcome, reason] of [
  ["FAILED", /failed on the ledger/],
  ["expired", /expired/],
  ["unknown", /in time/],
]) {
  test(`setup stops when the transaction is ${outcome}`, async (t) => {
    fundLocally(t);
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const server = {
      async getLedgerEntries(...keys) {
        return accounts(keys, 40, 20n);
      },
      async sendTransaction() {
        return { status: "PENDING" };
      },
      async getTransaction() {
        if (outcome === "FAILED") return { status: "FAILED", ledger: 42 };
        if (outcome === "unknown") now += 120_000;
        return {
          status: "NOT_FOUND",
          latestLedgerCloseTime: outcome === "expired" ? now / 1_000 + 120 : 123,
        };
      },
    };
    await assert.rejects(setup(network(server), "USDC"), (error) => {
      assert.ok(error instanceof AlgolError);
      assert.match(error.message, /test asset could not be prepared/);
      assert.match(error.message, reason);
      return true;
    });
  });
}
