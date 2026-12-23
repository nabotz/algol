// Acceptance tests for task 001. Workers must not edit this folder.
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

const PAY = ["node", "acceptance/fixtures/pay.mjs"];

const EXAMPLES = [
  // fault, example, verdict, payments, exit code, POLL_SECONDS
  ["none", "naive", "PASS", 1, 0, 60],
  ["none", "safe", "PASS", 1, 0, 60],
  ["drop-before", "naive", "PASS", 1, 0, 60],
  ["drop-before", "safe", "PASS", 1, 0, 60],
  ["drop-send", "naive", "DOUBLE_PAID", 2, 1, 60],
  ["drop-send", "safe", "PASS", 1, 0, 60],
  ["hide-status", "naive", "DOUBLE_PAID", 2, 1, 10],
  ["hide-status", "safe", "PASS", 1, 0, 10],
];

const MISBEHAVIOUR = [
  // name, command, verdict, payments (null: not checked), exit code, number of runs
  ["two payments in one transaction", [...PAY, "two-ops"], "DOUBLE_PAID", 2, 1, 1],
  ["paid, but the app keeps saying failed", [...PAY, "stubborn"], "FALSE_FAILURE", 1, 1, 2],
  ["says paid without paying", ["node", "-e", "process.exit(0)"], "FALSE_SUCCESS", 0, 1, 1],
  ["says failed without paying", ["node", "-e", "process.exit(3)"], "NOT_PAID", 0, 2, 2],
  ["wrong amount", [...PAY, "wrong-amount"], "UNKNOWN", null, 2, 1],
  ["one payment goes around the proxy", [...PAY, "mixed"], "UNKNOWN", null, 2, 1],
];

describe("gate 001 on Testnet", { concurrency: 4 }, () => {
  for (const [fault, example, verdict, paid, exitCode, poll] of EXAMPLES) {
    test(`${example} under ${fault}: ${verdict}`, LIVE, async () => {
      const env = { POLL_SECONDS: String(poll) };
      const { code, trial } = await runTrial(fault, ["node", `examples/${example}.mjs`], { env });
      assert.equal(trial.verdict, verdict, trial.reason);
      assert.equal(trial.paid, paid);
      assert.equal(code, exitCode);
      if (fault === "none")
        assert.equal(trial.runs.length, 1, "a successful app must not be run again");
      else assert.ok(trial.faultHits >= 1, "the fault never took effect");
      if (verdict === "DOUBLE_PAID") {
        assert.equal(trial.runs.length, 2);
        assert.notEqual(trial.runs[0].exitCode, 0, "the first run must have reported a failure");
        assert.equal(new Set(trial.txHashes).size, 2);
      }
      await assertLedgerAgrees(trial);
    });
  }

  for (const [name, command, verdict, paid, exitCode, runs] of MISBEHAVIOUR) {
    test(`${name}: ${verdict}`, LIVE, async () => {
      const { code, trial } = await runTrial("none", command);
      assert.equal(trial.verdict, verdict, trial.reason);
      assert.equal(code, exitCode);
      assert.equal(trial.runs.length, runs);
      if (paid !== null) {
        assert.equal(trial.paid, paid);
        await assertLedgerAgrees(trial);
      }
    });
  }

  test("a fault that never took effect is UNKNOWN", LIVE, async () => {
    const { code, trial } = await runTrial("drop-send", [...PAY, "bypass"]);
    assert.equal(trial.verdict, "UNKNOWN");
    assert.equal(trial.faultHits, 0);
    assert.equal(code, 2);
  });

  test("a reply that the app stopped waiting for is a lost reply", LIVE, async () => {
    const { code, trial } = await runTrial("drop-send", [...PAY, "impatient"]);
    assert.equal(trial.verdict, "DOUBLE_PAID", trial.reason);
    assert.equal(trial.paid, 2);
    assert.ok(trial.faultHits >= 1);
    assert.notEqual(trial.runs[0].exitCode, 0);
    assert.equal(code, 1);
    await assertLedgerAgrees(trial);
  });

  test("a leftover background process cannot hang Algol", { timeout: 90_000 }, async () => {
    const { code, trial } = await runTrial("none", [...PAY, "leftover"], {
      options: ["--timeout", "5"],
    });
    assert.equal(trial.verdict, "UNKNOWN");
    assert.deepEqual(trial.runs, [{ exitCode: null, timedOut: true }]);
    assert.equal(code, 2);
  });

  test("npm can be used as the command, also on Windows", LIVE, async () => {
    const { trial } = await runTrial("none", ["npm", "--version"]);
    assert.deepEqual(trial.runs, [{ exitCode: 0, timedOut: false }]);
    assert.equal(trial.verdict, "FALSE_SUCCESS");
  });

  test("arguments reach the command unchanged", LIVE, async () => {
    const odd = 'two words & "quotes" %PATH% ^';
    const check = `process.exit(process.argv[1] === ${JSON.stringify(odd)} ? 7 : 8)`;
    const { trial } = await runTrial("none", ["node", "-e", check, odd]);
    assert.equal(trial.runs[0].exitCode, 7);
  });

  test("a command that hangs is stopped and is UNKNOWN", LIVE, async () => {
    const hang = ["node", "-e", "setInterval(() => {}, 1000)"];
    const { code, trial } = await runTrial("none", hang, { options: ["--timeout", "5"] });
    assert.equal(trial.verdict, "UNKNOWN");
    assert.deepEqual(trial.runs, [{ exitCode: null, timedOut: true }]);
    assert.equal(code, 2);
  });
});

test(
  "the public network is refused before anything else happens",
  { timeout: 30_000 },
  async () => {
    const fake = await startPublicNetwork(({ id }) => ({
      jsonrpc: "2.0",
      id,
      result: { passphrase: PUBLIC, protocolVersion: 30 },
    }));
    try {
      const ran = ["node", "-e", "console.error('COMMAND RAN')"];
      const result = await algol(["test", "--rpc", fake.url, "--json", "--", ...ran]);
      assert.equal(result.code, 2);
      assert.match(result.stderr, /mainnet|public network/i);
      assert.doesNotMatch(result.stderr, /COMMAND RAN/);
      assert.deepEqual([...new Set(fake.requests)], ["getNetwork"]);
    } finally {
      fake.close();
    }
  },
);
