import assert from "node:assert/strict";
import { test } from "node:test";
import { exitCodes, judge } from "../dist/verdict.js";

for (const [paid, codes, verdict, code] of [
  [2, [0], "DOUBLE_PAID", 1],
  [2, [1, 1], "DOUBLE_PAID", 1],
  [1, [1, 3], "FALSE_FAILURE", 1],
  [0, [0], "FALSE_SUCCESS", 1],
  [0, [2, 1], "NOT_PAID", 0],
  [1, [0], "PASS", 0],
  [1, [1, 0], "PASS", 0],
]) {
  test(`${paid} payments, app exits ${codes.join(" then ")}: ${verdict}`, () => {
    const runs = codes.map((exitCode) => ({ exitCode, timedOut: false }));
    const result = judge({ fault: "none", faultHits: 0, paid, runs });
    assert.equal(result.verdict, verdict);
    assert.equal(exitCodes[result.verdict], code);
  });
}

for (const [cause, evidence] of [
  ["missing sequence evidence", { problem: "Unexplained sequence change." }],
  ["no confirmed drop", { faultHits: 0 }],
  ["timeout on retry", { runs: [{ exitCode: 1, timedOut: false }, { exitCode: null, timedOut: true }] }],
  ["killed command", { runs: [{ exitCode: null, timedOut: false }] }],
]) {
  test(`${cause} takes precedence over a double payment`, () => {
    const result = judge({
      fault: "drop-send", faultHits: 1, paid: 2, runs: [{ exitCode: 0, timedOut: false }], ...evidence,
    });
    assert.equal(result.verdict, "UNKNOWN");
    assert.equal(exitCodes[result.verdict], 2);
  });
}
