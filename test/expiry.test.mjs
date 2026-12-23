import assert from "node:assert/strict";
import { test } from "node:test";
import { provesAbsence, resolveSubmission } from "../dist/ledger.js";

const network = (rpc) => ({ rpc, signal: new AbortController().signal });

const missing = {
  status: "NOT_FOUND",
  oldestLedger: 42,
  latestLedger: 60,
  latestLedgerCloseTime: "1001",
};

test("only a complete history through a close strictly after maxTime proves absence", () => {
  assert.equal(provesAbsence(missing, 42, 1000), true);
  assert.equal(provesAbsence(missing, 41, 1000), false);
  assert.equal(provesAbsence(missing, 42, 1001), false);
  assert.equal(provesAbsence(missing, 42, 0), false);
  assert.equal(provesAbsence({ ...missing, status: "FAILED" }, 42, 1000), false);
});

test("a lost lookup between NOT_FOUND and a ledger failure does not hide the failure", async () => {
  let reads = 0;
  const server = {
    async getTransaction() {
      if (++reads === 1) return missing;
      if (reads === 2) throw new Error("reply lost");
      return { status: "FAILED", ledger: 61 };
    },
  };
  const sub = { hash: "a".repeat(64), maxTime: 1001, needsLookup: true };
  const receipt = await resolveSubmission(network(server), sub, 42, Date.now() + 5_000);
  assert.equal(receipt.status, "FAILED");
  assert.equal(receipt.ledger, 61);
});

test("a stalled lookup cannot outlast the receipt deadline", { timeout: 2_000 }, async () => {
  const pending = Promise.withResolvers();
  const server = { getTransaction: () => pending.promise };
  const sub = { hash: "b".repeat(64), maxTime: 0, needsLookup: true };
  assert.equal(await resolveSubmission(network(server), sub, 42, Date.now() + 50), undefined);
});
