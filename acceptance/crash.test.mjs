// Acceptance tests for task 009. Workers must not edit this folder.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { LIVE, algol, assertLedgerAgrees, runTrial } from "./helpers.mjs";

const HORIZON = ["node", "acceptance/fixtures/horizon.mjs"];
const CRASH = ["node", "acceptance/fixtures/crash.mjs"];
const KILLED = { exitCode: null, timedOut: false, killed: true };
const PAID = { exitCode: 0, timedOut: false };
const folder = mkdtempSync(join(tmpdir(), "algol-crash-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const TRIALS = [
  // name, command, verdict, payments, exit code, new transactions in the second run, options
  ["a naive app over RPC", ["node", "examples/naive.mjs"], "DOUBLE_PAID", 2, 1, 1],
  ["a safe app over RPC", ["node", "examples/safe.mjs"], "PASS", 1, 0, 0],
  ["a naive app over Horizon", [...HORIZON, "naive"], "DOUBLE_PAID", 2, 1, 1],
  ["a naive app over Horizon, async", [...HORIZON, "async"], "DOUBLE_PAID", 2, 1, 1],
  ["a safe app over Horizon", [...HORIZON, "safe"], "PASS", 1, 0, 0],
  ["a scheduled job", ["node", "examples/cron/test.mjs"], "DOUBLE_PAID", 2, 1, 1],
  ["an app that saves the hash in its error handler", [...CRASH, "late"], "DOUBLE_PAID", 2, 1, 1],
  ["an app whose child process pays", [...CRASH, "parent"], "PASS", 1, 0, 0],
  [
    "a naive app that pays USDC",
    ["node", "examples/naive.mjs"],
    "DOUBLE_PAID",
    2,
    1,
    1,
    ["--asset", "USDC"],
  ],
  [
    "a safe app that pays USDC",
    ["node", "examples/safe.mjs"],
    "PASS",
    1,
    0,
    0,
    ["--asset", "USDC"],
  ],
];

describe("crash on Testnet", { concurrency: 4 }, () => {
  for (const [name, command, verdict, paid, exitCode, again, options = []] of TRIALS) {
    test(`${name}: ${verdict}`, LIVE, async () => {
      const { code, trial } = await runTrial("crash", command, {
        env: { POLL_SECONDS: "60" },
        options,
      });
      assert.deepEqual(trial.runs, [KILLED, PAID], trial.reason);
      assert.deepEqual([trial.verdict, trial.paid, code], [verdict, paid, exitCode], trial.reason);
      assert.equal(trial.faultHits, 1);
      // A safe app may look its transaction up or send the same one again. Both are fine.
      const [, { hash }] = trial.events;
      const events = trial.events.filter((event) => event.run === 1 || event.hash !== hash);
      assert.deepEqual(
        events.map(({ run, type }) => `${run} ${type}`),
        [
          "1 run-started",
          "1 submitted",
          "1 app-killed",
          "1 run-ended",
          "2 run-started",
          ...Array(again).fill("2 submitted"),
          "2 run-ended",
        ],
      );
      const [, , killed, ended] = trial.events;
      assert.equal(killed.hash, hash);
      assert.equal(ended.killed, true);
      if (verdict === "DOUBLE_PAID") {
        assert.equal(new Set(trial.txHashes).size, 2);
        assert.match(trial.reason, /before/i, "the advice must say when to save the transaction");
      }
      assert.match(trial.asset, options.length ? /^USDC:G[A-Z2-7]{55}$/ : /^XLM$/);
      await assertLedgerAgrees(trial);
    });
  }

  test("the same error handler is good enough for a lost reply", LIVE, async () => {
    const { code, trial } = await runTrial("drop-send", [...CRASH, "late"]);
    assert.deepEqual([trial.verdict, trial.paid, code], ["PASS", 1, 0], trial.reason);
  });

  test("an app that gives up at about the same moment still gets a verdict", LIVE, async () => {
    const { code, trial } = await runTrial("crash", [
      "node",
      "acceptance/fixtures/pay.mjs",
      "impatient",
    ]);
    assert.deepEqual(
      [trial.verdict, trial.paid, trial.runs.length, code],
      ["DOUBLE_PAID", 2, 2, 1],
      trial.reason,
    );
    assert.ok(trial.faultHits >= 1);
    await assertLedgerAgrees(trial);
  });

  test("an app that never pays through the proxy is UNKNOWN", LIVE, async () => {
    const { code, trial } = await runTrial("crash", ["node", "-e", "process.exit(0)"]);
    assert.deepEqual([trial.verdict, trial.faultHits, code], ["UNKNOWN", 0, 2]);
  });

  test("all five faults run by default", LIVE, async () => {
    const { stdout, stderr } = await algol([
      "test",
      "--json",
      "--",
      "node",
      "-e",
      "process.exit(0)",
    ]);
    const { trials } = JSON.parse(stdout);
    assert.deepEqual(
      trials.map(({ fault }) => fault),
      ["none", "drop-before", "drop-send", "hide-status", "crash"],
      stderr,
    );
  });

  test("the report tells the story", LIVE, async () => {
    const file = join(folder, "crash.html");
    const { trial } = await runTrial("crash", [...HORIZON, "naive"], {
      options: ["--report", file],
    });
    assert.equal(trial.verdict, "DOUBLE_PAID", trial.reason);
    const page = readFileSync(file, "utf8");
    assert.match(page, /<section\b[^>]*data-fault="crash"[^>]*data-verdict="DOUBLE_PAID"/);
    const text = page
      .replace(/<style[\s\S]*?<\/style>/, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ");
    assert.ok(
      text.includes("20 XLM instead of 10 XLM") && text.includes("2 payments, 20 XLM"),
      text,
    );
    assert.match(text, /stopped|killed/i);
    assert.doesNotMatch(text, /undefined|null|timed out|ran out of time/i);
  });
});

test("the documents explain crash", () => {
  const [readme, plan] = ["README.md", "docs/PLAN.md"].map((file) => readFileSync(file, "utf8"));
  for (const text of [readme, plan]) assert.match(text, /\| `crash` \|/);
  assert.doesNotMatch(readme, /\ball four\b|\bfour (faults|trials)\b/i);
});
