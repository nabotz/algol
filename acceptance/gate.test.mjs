// Acceptance tests for task 001. Workers must not edit this folder.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { describe, test } from "node:test";
import { transfersOnLedger } from "./ledger.mjs";

const SECRET = /\bS[A-Z2-7]{55}\b/;
const PAY = ["node", "acceptance/fixtures/pay.mjs"];
const LIVE = { timeout: 300_000 };

function algol(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["dist/cli.js", ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function runTrial(fault, command, { env, options = [] } = {}) {
  const result = await algol(["test", "--fault", fault, ...options, "--json", "--", ...command], env);
  assert.doesNotMatch(result.stdout + result.stderr, SECRET, "a secret key was printed");
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    assert.fail(`stdout is not JSON (exit ${result.code}): ${result.stdout}\n${result.stderr}`);
  }
  assert.equal(report.version, 1);
  assert.equal(report.trials.length, 1);
  const [trial] = report.trials;
  assert.equal(trial.fault, fault);
  assert.equal(trial.expected, 1);
  return { code: result.code, trial };
}

async function assertLedgerAgrees(trial) {
  const transfers = await transfersOnLedger(trial);
  for (const { asset, amount } of transfers) {
    assert.equal(asset, "native");
    assert.equal(amount, trial.amount);
  }
  assert.deepEqual([...trial.txHashes].sort(), transfers.map((t) => t.hash).sort(), "Horizon disagrees with Algol");
  assert.equal(trial.paid, transfers.length);
}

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
  ["says failed without paying", ["node", "-e", "process.exit(3)"], "NOT_PAID", 0, 0, 2],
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
      if (fault === "none") assert.equal(trial.runs.length, 1, "a successful app must not be run again");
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
    const { code, trial } = await runTrial("none", [...PAY, "leftover"], { options: ["--timeout", "5"] });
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

test("the public network is refused before anything else happens", { timeout: 30_000 }, async () => {
  const methods = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { id, method } = JSON.parse(body);
      methods.push(method);
      const result = { passphrase: "Public Global Stellar Network ; September 2015", protocolVersion: 30 };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const rpcUrl = `http://127.0.0.1:${server.address().port}`;
    const ran = ["node", "-e", "console.error('COMMAND RAN')"];
    const result = await algol(["test", "--rpc", rpcUrl, "--json", "--", ...ran]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /mainnet|public network/i);
    assert.doesNotMatch(result.stderr, /COMMAND RAN/);
    assert.deepEqual([...new Set(methods)], ["getNetwork"]);
  } finally {
    server.close();
  }
});
