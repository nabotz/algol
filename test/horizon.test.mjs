import assert from "node:assert/strict";
import { test } from "node:test";
import { horizonRefused } from "../dist/horizon.js";

function error(code) {
  return JSON.stringify({ extras: { result_codes: { transaction: code } } });
}

test("only an unambiguous 400 transaction code proves a Horizon refusal", () => {
  assert.equal(horizonRefused(400, error("tx_bad_auth")), true);
  assert.equal(horizonRefused(400, error("tx_failed")), false);
  assert.equal(horizonRefused(400, error("tx_fee_bump_inner_failed")), false);
  assert.equal(horizonRefused(400, error(undefined)), false);
  assert.equal(horizonRefused(400, "not JSON"), false);
  assert.equal(horizonRefused(504, error("tx_bad_seq")), false);
  assert.equal(horizonRefused(500, ""), false);
});

test("async Horizon errors carry the transaction result in XDR", () => {
  const reply = (xdr) => JSON.stringify({ tx_status: "ERROR", error_result_xdr: xdr });
  assert.equal(horizonRefused(400, reply("AAAAAAAAAGT////7AAAAAA==")), true); // tx_bad_seq
  assert.equal(horizonRefused(400, reply("AAAAAAAAAGT/////AAAAAAAAAAA=")), false); // tx_failed
  assert.equal(horizonRefused(400, reply("truncated")), false);
});
