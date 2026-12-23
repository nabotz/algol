// Acceptance tests for task 002. Workers must not edit this folder.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  LIVE,
  PUBLIC,
  algol,
  assertLedgerAgrees,
  runTrial,
  startPublicNetwork,
} from "./helpers.mjs";

const PAY = ["node", "acceptance/fixtures/horizon.mjs"];

const TRIALS = [
  // fault, mode, verdict, payments, exit code, number of runs
  ["none", "naive", "PASS", 1, 0, 1],
  ["drop-before", "naive", "PASS", 1, 0, 2],
  ["drop-before", "safe", "PASS", 1, 0, 2],
  ["drop-send", "naive", "DOUBLE_PAID", 2, 1, 2],
  ["drop-send", "safe", "PASS", 1, 0, 2],
  ["drop-send", "async", "DOUBLE_PAID", 2, 1, 2],
  ["hide-status", "naive", "DOUBLE_PAID", 2, 1, 2],
  ["hide-status", "safe", "PASS", 1, 0, 2],
  ["none", "both", "DOUBLE_PAID", 2, 1, 1],
  ["none", "underfunded", "NOT_PAID", 0, 2, 2],
  ["none", "refused", "NOT_PAID", 0, 2, 2],
  ["drop-before", "gives-up", "NOT_PAID", 0, 0, 2],
  ["none", "rpc", "PASS", 1, 0, 1],
];

describe("Horizon on Testnet", { concurrency: 4 }, () => {
  for (const [fault, mode, verdict, paid, exitCode, runs] of TRIALS) {
    test(`${mode} under ${fault}: ${verdict}`, LIVE, async () => {
      const { code, trial } = await runTrial(fault, [...PAY, mode]);
      assert.equal(trial.verdict, verdict, trial.reason);
      assert.equal(trial.paid, paid);
      assert.equal(code, exitCode);
      assert.equal(trial.runs.length, runs);
      if (fault !== "none") assert.ok(trial.faultHits >= 1, "the fault never took effect");
      await assertLedgerAgrees(trial);
    });
  }

  test("certificates that the user already trusts stay trusted", LIVE, async () => {
    const own = "acceptance/fixtures/other-ca.pem";
    const check = `
      const { readFileSync } = require("node:fs");
      const body = (file) => readFileSync(file, "utf8").replace(/\\s/g, "");
      process.exit(body(process.env.NODE_EXTRA_CA_CERTS).includes(body("${own}")) ? 7 : 8);`;
    const { trial } = await runTrial("none", ["node", "-e", check], {
      env: { NODE_EXTRA_CA_CERTS: own },
    });
    assert.equal(trial.runs[0].exitCode, 7);
  });
});

test(
  "a Horizon server on the public network is refused before the command runs",
  { timeout: 60_000 },
  async () => {
    const fake = await startPublicNetwork(() => ({
      network_passphrase: PUBLIC,
      history_latest_ledger: 1,
    }));
    try {
      const ran = ["node", "-e", "console.error('COMMAND RAN')"];
      const result = await algol([
        "test",
        "--horizon",
        fake.url,
        "--fault",
        "none",
        "--json",
        "--",
        ...ran,
      ]);
      assert.equal(result.code, 2);
      assert.match(result.stderr, /mainnet|public network/i);
      assert.doesNotMatch(result.stderr, /COMMAND RAN/);
      assert.deepEqual([...new Set(fake.requests)], ["/"]);
    } finally {
      fake.close();
    }
  },
);
