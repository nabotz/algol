// Acceptance tests for task 005. Workers must not edit this folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import {
  LIVE,
  PUBLIC,
  algol,
  assertLedgerAgrees,
  runTrial,
  startPublicNetwork,
} from "./helpers.mjs";

const folder = mkdtempSync(join(tmpdir(), "algol-report-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const NAIVE = ["node", "acceptance/fixtures/horizon.mjs", "naive"];
const SECRET = /\bS[A-Z2-7]{55}\b/;

async function report(name, faults, command, options = []) {
  const file = join(folder, name);
  const chosen = faults.flatMap((fault) => ["--fault", fault]);
  const result = await algol([
    "test",
    ...chosen,
    ...options,
    "--report",
    file,
    "--json",
    "--",
    ...command,
  ]);
  assert.ok(existsSync(file), `no report was written (exit ${result.code}): ${result.stderr}`);
  const html = readFileSync(file, "utf8");
  assert.doesNotMatch(html + result.stdout + result.stderr, SECRET, "a secret key was shown");
  assertStandsAlone(html);
  return { ...result, html, json: JSON.parse(result.stdout) };
}

function assertStandsAlone(html) {
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<html[^>]*\slang=/i);
  assert.match(html, /<meta[^>]*charset/i);
  assert.match(html, /<meta[^>]*viewport/i);
  assert.match(html, /<title>[^<]+<\/title>/i);
  assert.doesNotMatch(html, /<(script|link|iframe|object|embed|img|video|audio|base|form)\b/i);
  assert.doesNotMatch(html, /@import|url\(|\ssrc=|\son[a-z]+=/i);
  for (const [, address] of html.matchAll(/href="([^"]*)"/g)) {
    assert.match(
      address,
      /^(#|https:\/\/stellar\.expert\/explorer\/testnet\/|https:\/\/github\.com\/)/,
    );
  }
}

const sections = (html) =>
  [...html.matchAll(/<section\b[^>]*data-fault="([^"]*)"[^>]*data-verdict="([^"]*)"[^>]*>/g)].map(
    ([, fault, verdict]) => ({ fault, verdict }),
  );
const textOf = (html) =>
  html
    .replace(/<(style|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ");
const unescaped = (text) =>
  text
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
/** The visible text of one trial, up to the next trial. */
const trialText = (html, fault) =>
  unescaped(
    textOf(
      "<section" +
        html
          .split(/<section\b(?=[^>]*data-fault=)/)
          .find((part) => part.includes(`data-fault="${fault}"`)),
    ),
  );
const steps = (trial) => trial.events.map(({ run, type }) => `${run} ${type}`);

describe("report", { concurrency: 4 }, () => {
  test("a double payment is shown with its evidence", LIVE, async () => {
    const { code, html, json } = await report(
      "new folder/double.html",
      ["none", "drop-send"],
      NAIVE,
    );
    assert.equal(code, 1);
    const [control, broken] = json.trials;
    assert.deepEqual(sections(html), [
      { fault: "none", verdict: "PASS" },
      { fault: "drop-send", verdict: "DOUBLE_PAID" },
    ]);
    assert.deepEqual(steps(control), ["1 run-started", "1 submitted", "1 run-ended"]);
    assert.deepEqual(steps(broken), [
      "1 run-started",
      "1 submitted",
      "1 reply-lost",
      "1 run-ended",
      "2 run-started",
      "2 submitted",
      "2 run-ended",
    ]);
    const [, first, lost, failed, , second, done] = broken.events;
    assert.equal(first.api, "horizon");
    assert.equal(lost.hash, first.hash);
    assert.notEqual(second.hash, first.hash);
    assert.deepEqual([failed.exitCode, failed.timedOut, done.exitCode], [1, false, 0]);
    assert.deepEqual(
      broken.payments.map((p) => p.hash),
      [first.hash, second.hash],
    );

    for (const trial of json.trials) {
      await assertLedgerAgrees(trial);
      assert.deepEqual(
        trial.payments.map((p) => p.hash),
        trial.txHashes,
      );
      const times = trial.events.map((event) => event.at);
      assert.deepEqual(times, [...times].sort());
      for (const at of times) assert.equal(new Date(at).toISOString(), at);
      for (const { hash, ledger, at } of trial.payments) {
        assert.ok(ledger > 0 && ledger <= trial.finalLedger);
        assert.match(at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
        assert.ok(html.includes(`href="https://stellar.expert/explorer/testnet/tx/${hash}"`));
        assert.ok(textOf(html).includes(hash), "the full hash is not visible");
      }
    }
    assert.match(textOf(html), /testnet/i);
    const good = trialText(html, "none");
    const bad = trialText(html, "drop-send");
    assert.ok(good.includes("1 payment, 10 XLM") && good.includes(control.reason), good);
    assert.ok(bad.includes("2 payments, 20 XLM") && bad.includes(broken.reason), bad);
    assert.match(bad, /failed/i, "what the app said is missing");
    assert.match(bad, /reply/i, "the lost reply is missing");
    assert.doesNotMatch(good, /lost|failed/i);
  });

  test("a hidden status is one event with a count, also without --report", LIVE, async () => {
    const { trial } = await runTrial("hide-status", [
      "node",
      "acceptance/fixtures/lookups.mjs",
      "3",
    ]);
    assert.equal(trial.verdict, "PASS", trial.reason);
    assert.deepEqual(steps(trial), [
      "1 run-started",
      "1 submitted",
      "1 status-hidden",
      "1 run-ended",
      "2 run-started",
      "2 run-ended",
    ]);
    const [, submitted, hidden] = trial.events;
    assert.equal(submitted.api, "rpc");
    assert.equal(submitted.count, undefined);
    assert.equal(hidden.hash, submitted.hash);
    assert.equal(hidden.count, 3);
  });

  test(
    "a 504 after the payment landed is a lost reply, and the run is the one that sent it",
    LIVE,
    async () => {
      const { json } = await report("504.html", ["hide-status"], NAIVE);
      const [trial] = json.trials;
      assert.equal(trial.verdict, "DOUBLE_PAID", trial.reason);
      const lost = trial.events.filter((event) => event.type === "reply-lost");
      assert.deepEqual(
        lost.map(({ run, hash }) => [run, hash]),
        [[1, trial.txHashes[0]]],
      );
    },
  );

  test("a blocked transaction is not-sent until the retry sends the same one", LIVE, async () => {
    const { json } = await report(
      "before.html",
      ["drop-before"],
      ["node", "acceptance/fixtures/horizon.mjs", "safe"],
    );
    const [trial] = json.trials;
    assert.equal(trial.verdict, "PASS", trial.reason);
    assert.deepEqual(steps(trial), [
      "1 run-started",
      "1 not-sent",
      "1 run-ended",
      "2 run-started",
      "2 submitted",
      "2 run-ended",
    ]);
    const [blocked] = trial.events.filter((event) => event.type === "not-sent");
    const [sent] = trial.events.filter((event) => event.type === "submitted");
    assert.match(blocked.hash, /^[0-9a-f]{64}$/);
    assert.equal(sent.hash, blocked.hash);
    assert.deepEqual(trial.txHashes, [blocked.hash]);
  });

  test("a control that never paid is not good news", LIVE, async () => {
    const { code, html, json } = await report(
      "control.html",
      ["none"],
      ["node", "-e", "process.exit(1)"],
    );
    const [trial] = json.trials;
    assert.deepEqual([trial.verdict, code], ["NOT_PAID", 2]);
    assert.match(trial.reason, /even without a fault/i);
    assert.ok(trialText(html, "none").includes(trial.reason));
    assert.match(textOf(html), /never paid/i);
    assert.doesNotMatch(textOf(html), /no double payment was seen/i);
  });

  test("missing evidence is not shown as a pass, and the command stays private", LIVE, async () => {
    const { code, html } = await report(
      "unknown.html",
      ["drop-send"],
      ["node", "-e", "/* private-token-123 */"],
    );
    assert.equal(code, 2);
    assert.deepEqual(sections(html), [{ fault: "drop-send", verdict: "UNKNOWN" }]);
    assert.doesNotMatch(html, /\bPASS\b/);
    assert.doesNotMatch(html, /private-token-123/);
  });
});

test("a run that stops with an error replaces the old report", { timeout: 60_000 }, async () => {
  const network = await startPublicNetwork(({ id }) => ({
    jsonrpc: "2.0",
    id,
    result: { passphrase: PUBLIC, protocolVersion: "27" },
  }));
  const file = join(folder, "old.html");
  writeFileSync(file, "<!doctype html><p>old result: PASS</p>");
  try {
    const { code, html, json } = await report(
      "old.html",
      ["none"],
      ["node", "-e", "process.exit(0)"],
      ["--rpc", network.url],
    );
    assert.equal(code, 2);
    assert.ok(json.error);
    assert.doesNotMatch(html, /\bPASS\b|old result/);
    assert.match(textOf(html), /public network/i, "Algol's own message is missing");
    assert.ok(!html.includes(network.url));
  } finally {
    network.close();
  }
});

test("--report without a file name does not take the next flag for one", () => {
  const cwd = mkdtempSync(join(folder, "flag-"));
  const args = [resolve("dist/cli.js"), "test", "--report", "--json", "--", "node", "-e", "0"];
  assert.equal(spawnSync(process.execPath, args, { cwd }).status, 2);
  assert.deepEqual(readdirSync(cwd), []);
});

test("an address with an API key never reaches the page", { timeout: 60_000 }, async () => {
  const address = "http://private-token-456.invalid/private-token-456?key=private-token-456";
  const { code, html } = await report(
    "private.html",
    ["none"],
    ["node", "-e", "0"],
    ["--rpc", address],
  );
  assert.equal(code, 2);
  assert.doesNotMatch(html, /private-token-456/);
  assert.doesNotMatch(html, /\bPASS\b/);
});

test(
  "a report that cannot be written stops Algol before it does anything",
  { timeout: 60_000 },
  async () => {
    const network = await startPublicNetwork(({ id }) => ({
      jsonrpc: "2.0",
      id,
      result: { passphrase: PUBLIC, protocolVersion: "27" },
    }));
    const blocked = join(folder, "this is a folder");
    mkdirSync(blocked);
    try {
      const { code } = await algol([
        "test",
        "--fault",
        "none",
        "--rpc",
        network.url,
        "--report",
        blocked,
        "--",
        "node",
        "-e",
        "0",
      ]);
      assert.equal(code, 2);
      assert.deepEqual(network.requests, []);
    } finally {
      network.close();
    }
  },
);
