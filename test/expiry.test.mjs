import assert from "node:assert/strict";
import { test } from "node:test";
import { provesAbsence } from "../dist/ledger.js";

const missing = { status: "NOT_FOUND", oldestLedger: 42, latestLedger: 60, latestLedgerCloseTime: "1001" };

test("only a complete history through a close strictly after maxTime proves absence", () => {
  assert.equal(provesAbsence(missing, 42, 1000), true);
  assert.equal(provesAbsence(missing, 41, 1000), false);
  assert.equal(provesAbsence(missing, 42, 1001), false);
  assert.equal(provesAbsence(missing, 42, 0), false);
  assert.equal(provesAbsence({ ...missing, status: "FAILED" }, 42, 1000), false);
});
