import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { prepareReport } from "../dist/report.js";

function folder(t) {
  const dir = mkdtempSync(resolve("algol-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("invalid options replace stale results without treating command arguments as Algol flags", (t) => {
  const dir = folder(t);
  const file = join(dir, "report.html");
  const other = join(dir, "other.html");
  writeFileSync(file, "old result");
  writeFileSync(other, "untouched");
  const { status } = spawnSync(process.execPath, [
    "dist/cli.js",
    "test",
    "--report",
    file,
    "--timeout",
    "0",
    "--",
    "node",
    "--report",
    other,
  ]);
  assert.equal(status, 2);
  const html = readFileSync(file, "utf8");
  assert.match(html, /--timeout must be a positive number/);
  assert.doesNotMatch(html, /old result|other\.html/);
  assert.equal(readFileSync(other, "utf8"), "untouched");
});

test("a syntax error still replaces --report=FILE without exposing the bad option", (t) => {
  const file = join(folder(t), "old.html");
  writeFileSync(file, "old result");
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["dist/cli.js", "test", "--unknown-private-option", `--report=${file}`, "--", "node", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(status, 2);
  assert.equal(stdout, "");
  assert.match(stderr, /--unknown-private-option/);
  const html = readFileSync(file, "utf8");
  assert.match(html, /Reading the test options failed/);
  assert.doesNotMatch(html, /old result|private-option/);
});

test("without -- a final --json still works and the old report is retired", (t) => {
  const file = join(folder(t), "old.html");
  writeFileSync(file, "old result");
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["dist/cli.js", "test", "--report", file, "--json"],
    { encoding: "utf8" },
  );
  assert.equal(status, 2);
  assert.match(stderr, /algol test --help/);
  const { version, error, trials } = JSON.parse(stdout);
  assert.deepEqual([version, trials], [1, []]);
  assert.match(error, /command/i);
  const html = readFileSync(file, "utf8");
  assert.match(html, /Usage: algol test/);
  assert.doesNotMatch(html, /old result/);
});

test("a double payment still leads the report when the control never paid", async (t) => {
  const file = join(folder(t), "mixed.html");
  const save = await prepareReport(file);
  const failed = { exitCode: 1, timedOut: false };
  const payment = { hash: "b".repeat(64), ledger: 123, at: "2026-01-01T00:00:00Z" };
  await save([
    {
      fault: "none",
      verdict: "NOT_PAID",
      reason: "Check the setup.",
      amount: "10.0000000",
      asset: "USDC:issuer1",
      runs: [failed, failed],
      events: [],
      payments: [],
    },
    {
      fault: "drop-send",
      verdict: "DOUBLE_PAID",
      reason: "Multiple payments landed.",
      amount: "10.0000000",
      asset: "USDC:issuer2",
      runs: [failed, { exitCode: 0, timedOut: false }],
      events: [],
      payments: [payment, payment],
    },
  ]);
  const html = readFileSync(file, "utf8");
  assert.match(html, /<h1>[^<]*pay twice/i);
  assert.match(html, /20 USDC instead of 10 USDC/);
  assert.match(html, /2 payments, 20 USDC/);
  assert.doesNotMatch(html, /issuer1|issuer2|XLM/);
});

test("an incomplete report keeps both payments in a completed transaction and escapes the reason", async (t) => {
  const file = join(folder(t), "partial.html");
  const save = await prepareReport(file);
  const payment = { hash: "a".repeat(64), ledger: 123, at: "2026-01-01T00:00:00Z" };
  await save(
    [
      {
        fault: "none",
        verdict: "DOUBLE_PAID",
        reason: "Check <payment> & retry.",
        amount: "10.0000000",
        asset: "XLM",
        runs: [{ exitCode: 0, timedOut: false }],
        events: [],
        payments: [payment, payment],
      },
    ],
    "Testnet Friendbot funding failed (429); try again later.",
  );
  const html = readFileSync(file, "utf8");
  assert.match(html, /incomplete/i);
  assert.match(html, /Friendbot funding failed \(429\)/);
  assert.match(html, /2 payments, 20 XLM/);
  assert.equal(
    html.split(`href="https://stellar.expert/explorer/testnet/tx/${payment.hash}"`).length - 1,
    2,
  );
  assert.match(html, /Check &lt;payment&gt; &amp; retry\./);
});
