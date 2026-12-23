// Acceptance tests for task 004. Workers must not edit this folder.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { account, hashOf, muxed, payment, startHorizon } from "./fake-horizon.mjs";
import { LIVE, algol, runTrial } from "./helpers.mjs";

const PAYER = account("payer");
const HOUR = 3600;
const text = (value) => ["text", value];

/** Ordinary payouts, each with its own reference, one every ten minutes. */
const payouts = (count, start = 0) =>
  Array.from({ length: count }, (_, i) =>
    payment({
      tx: `payout ${i}`,
      at: start + i * 600,
      to: `worker ${i}`,
      amount: `${i + 1}.0000000`,
      memo: text(`order ${i}`),
    }),
  );

async function scan(payments, { options = [], fail, address = PAYER, json = true } = {}) {
  const horizon = await startHorizon(PAYER, payments, { fail });
  try {
    const result = await algol([
      "scan",
      address,
      "--horizon",
      horizon.url,
      ...options,
      ...(json ? ["--json"] : []),
    ]);
    return {
      ...result,
      report: json && result.code !== 2 ? JSON.parse(result.stdout) : undefined,
      requests: horizon.requests,
    };
  } finally {
    horizon.close();
  }
}

const levels = (report) => report.findings.map((finding) => finding.level);

describe("scan", { concurrency: 4 }, () => {
  test("a payment reference that was paid twice is LIKELY", async () => {
    const twice = [100_000, 100_050].map((at, i) =>
      payment({
        tx: `twice ${i}`,
        at,
        amount: "25.5000000",
        memo: text("claim 7"),
        asset: ["USDC", "issuer"],
      }),
    );
    const { code, report } = await scan([...payouts(30), ...twice]);
    assert.equal(code, 1);
    assert.equal(report.version, 1);
    assert.equal(report.network, "Public Global Stellar Network ; September 2015");
    assert.equal(report.address, PAYER);
    assert.equal(report.checked, 32);
    assert.equal(report.reachedEnd, true);
    assert.equal(report.noisy, false);
    assert.equal(report.from, "2026-12-01T00:00:00Z");
    assert.equal(report.to, "2026-12-02T03:47:30Z");
    assert.deepEqual(report.findings, [
      {
        level: "LIKELY",
        recipient: account("alice"),
        asset: `USDC:${account("issuer")}`,
        amount: "25.5000000",
        memo: "text:claim 7",
        extra: "25.5000000",
        gapSeconds: 50,
        payments: [
          { hash: hashOf("twice 0"), at: "2026-12-02T03:46:40Z" },
          { hash: hashOf("twice 1"), at: "2026-12-02T03:47:30Z" },
        ],
      },
    ]);
  });

  test("three payments of one reference are one finding, and extra is exact", async () => {
    const thrice = [0, 300, 900].map((at, i) =>
      payment({
        tx: `thrice ${i}`,
        at: 50_000 + at,
        amount: "922337203685.4775807",
        memo: ["id", "42"],
      }),
    );
    const { report } = await scan([...payouts(30), ...thrice]);
    assert.deepEqual(levels(report), ["LIKELY"]);
    assert.equal(report.findings[0].memo, "id:42");
    assert.equal(report.findings[0].extra, "1844674407370.9551614");
    assert.equal(report.findings[0].gapSeconds, 600);
    assert.equal(report.findings[0].payments.length, 3);
  });

  test("a reused memo is a reference only where at least 80% of the memos are new", async () => {
    const twice = ["order a", "order b"].flatMap((memo, i) =>
      [0, HOUR].map((gap) =>
        payment({ tx: `${memo} ${gap}`, at: 500_000 + i * 600 + gap, memo: text(memo) }),
      ),
    );
    const found = async (others) => levels((await scan([...payouts(others), ...twice])).report);
    assert.deepEqual(await found(16), ["LIKELY", "LIKELY"]);
    assert.deepEqual(await found(15), []);
  });

  test("a payroll batch that was sent twice is LIKELY for every recipient", async () => {
    const batch = [0, 90].flatMap((gap, i) =>
      ["ana", "budi", "budi", "citra"].map((to) =>
        payment({
          tx: `payroll ${i}`,
          at: 65_000 + gap,
          to,
          amount: `${to.length}.5000000`,
          memo: text("payroll dec"),
        }),
      ),
    );
    const { report } = await scan([...payouts(30), ...batch]);
    assert.deepEqual(levels(report), ["LIKELY", "LIKELY", "LIKELY"]);
    const extra = Object.fromEntries(
      report.findings.map((finding) => [finding.recipient, finding.extra]),
    );
    assert.deepEqual(extra, {
      [account("ana")]: "3.5000000",
      [account("budi")]: "9.0000000",
      [account("citra")]: "5.5000000",
    });
    for (const { payments } of report.findings) {
      assert.deepEqual(
        payments.map((p) => p.hash),
        [hashOf("payroll 0"), hashOf("payroll 1")],
      );
    }
  });

  test("a later payment outside the window is left out of the finding", async () => {
    const mixed = [0, 40, 9 * HOUR].map((gap, i) =>
      payment({ tx: `mixed ${i}`, at: 30_000 + gap }),
    );
    const { report } = await scan([...payouts(30), ...mixed]);
    assert.deepEqual(levels(report), ["POSSIBLE"]);
    assert.deepEqual(
      report.findings[0].payments.map((p) => p.hash),
      [hashOf("mixed 0"), hashOf("mixed 1")],
    );
    assert.equal(report.findings[0].extra, "10.0000000");
  });

  test("a reference that comes back after more than a day is not reported", async () => {
    const late = [0, 25 * HOUR].map((at, i) =>
      payment({ tx: `late ${i}`, at, memo: text("invoice 9") }),
    );
    const { code, report } = await scan([...payouts(30), ...late]);
    assert.equal(code, 0);
    assert.deepEqual(report.findings, []);
  });

  test("a deposit tag with several amounts is not a reference", async () => {
    const deposits = ["5", "5", "8"].map((amount, i) =>
      payment({
        tx: `deposit ${i}`,
        at: 40_000 + i * HOUR,
        to: "exchange",
        amount: `${amount}.0000000`,
        memo: text("tag 551"),
      }),
    );
    const { code, report } = await scan([...payouts(30), ...deposits]);
    assert.equal(code, 0);
    assert.deepEqual(report.findings, []);
  });

  test("an account that always reuses its memos has no references", async () => {
    const habit = Array.from({ length: 24 }, (_, i) =>
      payment({
        tx: `habit ${i}`,
        at: i * HOUR,
        to: `friend ${i >> 1}`,
        memo: text(`note ${i >> 1}`),
      }),
    );
    const { report } = await scan(habit);
    assert.deepEqual(report.findings, []);
  });

  test("a quick repeat without a memo is POSSIBLE", async () => {
    const quick = [70_000, 70_040].map((at, i) => payment({ tx: `quick ${i}`, at }));
    const { code, report } = await scan([...payouts(30), ...quick]);
    assert.equal(code, 1);
    assert.deepEqual(levels(report), ["POSSIBLE"]);
    assert.equal(report.findings[0].memo, null);
    assert.equal(report.findings[0].asset, "XLM");
    assert.equal(report.findings[0].gapSeconds, 40);
  });

  test("a slow repeat without a memo is not reported", async () => {
    const slow = [70_000, 70_301].map((at, i) => payment({ tx: `slow ${i}`, at }));
    assert.deepEqual((await scan([...payouts(30), ...slow])).report.findings, []);
  });

  test("a routine that always sends the same payment is not a retry", async () => {
    const routine = Array.from({ length: 20 }, (_, i) =>
      payment({ tx: `routine ${i}`, at: i * 40, to: "bob" }),
    );
    assert.deepEqual((await scan(routine)).report.findings, []);
  });

  test("a burst of quick retries is one finding", async () => {
    const burst = [0, 15, 30, 45, 60].map((gap, i) =>
      payment({ tx: `burst ${i}`, at: 70_000 + gap }),
    );
    const { report } = await scan([...payouts(30), ...burst]);
    assert.deepEqual(levels(report), ["POSSIBLE"]);
    assert.equal(report.findings[0].payments.length, 5);
    assert.equal(report.findings[0].extra, "40.0000000");
  });

  test("a regular salary that went out twice once is found", async () => {
    const day = 24 * HOUR;
    const months = Array.from({ length: 12 }, (_, i) =>
      payment({ tx: `month ${i}`, at: i * 30 * day, to: "dewi", amount: "500.0000000" }),
    );
    const again = payment({
      tx: "month 7 again",
      at: 7 * 30 * day + 45,
      to: "dewi",
      amount: "500.0000000",
    });
    const { report } = await scan([...months, again]);
    assert.deepEqual(levels(report), ["POSSIBLE"]);
    assert.deepEqual(
      report.findings[0].payments.map((p) => p.hash),
      [hashOf("month 7"), hashOf("month 7 again")],
    );
  });

  test("a batch that the limit cuts in half is not judged", async () => {
    // The newer batch pays four people, the older one pays the same four and a fifth. Half of it is out of reach.
    const batch = (tx, at, people) =>
      people.map((to) => payment({ tx, at, to, memo: text("payroll") }));
    const older = batch("older", 10_000, ["eka", "ana", "budi", "citra", "dewi"]);
    const newer = batch("newer", 10_000 + 2 * HOUR, ["ana", "budi", "citra", "dewi"]);
    const { report } = await scan([...older, ...newer, ...payouts(30, 100_000)], {
      options: ["--limit", "38"],
    });
    assert.equal(report.reachedEnd, false);
    assert.equal(report.checked, 34);
    assert.deepEqual(report.findings, []);
  });

  test("only what this account really sent is compared", async () => {
    const pair = (name, change) =>
      [0, 30].map((at, i) =>
        payment({ tx: `${name} ${i}`, at: 60_000 + at, to: name, ...change(i) }),
      );
    const { code, report } = await scan([
      ...payouts(30),
      ...pair("incoming", () => ({ from: account("someone else"), to: "payer" })),
      ...pair("failed", (i) => ({ ok: i === 0 })),
      ...pair("one batch", () => ({ tx: "batch" })),
      ...pair("two issuers", (i) => ({ asset: ["USDC", `issuer ${i}`] })),
      ...pair("two memos", (i) => ({ memo: text(`part ${i}`) })),
      ...pair("two customers", (i) => ({ muxed: muxed("two customers", i + 1) })),
      ...pair("another type", () => ({ type: "account_merge" })),
    ]);
    assert.equal(code, 0);
    assert.deepEqual(report.findings, []);
    assert.equal(report.checked, 30 + 1 + 2 + 2 + 2 + 2);
  });

  test("a pair on both sides of a page is found, and a short scan admits that it was short", async () => {
    const split = [0, 20].map((i) => payment({ tx: `split ${i}`, at: 250 * 600 + i, to: "carol" }));
    const history = [...payouts(450), ...split];
    const full = await scan(history);
    assert.equal(full.report.checked, 452);
    assert.equal(full.report.reachedEnd, true);
    assert.deepEqual(levels(full.report), ["POSSIBLE"]);
    const short = await scan(history, { options: ["--limit", "150"] });
    assert.equal(short.report.checked, 149);
    assert.equal(short.report.reachedEnd, false);
    assert.equal(short.code, 0);
  });

  test("an account without payments gives an empty scan", async () => {
    const { code, report } = await scan([]);
    assert.equal(code, 0);
    assert.deepEqual(
      [report.checked, report.from, report.to, report.reachedEnd],
      [0, null, null, true],
    );
  });

  test("findings are sorted by level, then newest first", async () => {
    const at = (name, start, memo) =>
      [0, 30].map((gap) => payment({ tx: `${name} ${gap}`, at: start + gap, to: name, memo }));
    const { report } = await scan([
      ...payouts(30),
      ...at("old possible", 1_000),
      ...at("old likely", 2_000, text("ref a")),
      ...at("new likely", 90_000, text("ref b")),
      ...at("new possible", 95_000),
    ]);
    assert.deepEqual(
      report.findings.map((finding) => finding.recipient),
      ["new likely", "old likely", "new possible", "old possible"].map(account),
    );
  });

  test("an account that repeats payments all the time is marked as noisy", async () => {
    const pairs = (count) =>
      Array.from({ length: count }, (_, i) =>
        [0, 20].map((gap) =>
          payment({ tx: `dust ${i} ${gap}`, at: 20_000 + i * HOUR + gap, to: `player ${i}` }),
        ),
      ).flat();
    const reference = [0, 50].map((gap) =>
      payment({ tx: `claim ${gap}`, at: 90_000 + gap, memo: text("claim 7") }),
    );
    const few = await scan([...payouts(30), ...reference, ...pairs(5)]);
    assert.equal(few.report.noisy, false);
    const many = [...payouts(30), ...reference, ...pairs(14)];
    const { code, report } = await scan(many);
    assert.equal(code, 1);
    assert.equal(report.noisy, true);
    assert.equal(report.findings.length, 15, "the JSON must keep every finding");

    const { stdout } = await scan(many, { json: false });
    const shown = (name) => stdout.includes(hashOf(name));
    assert.ok(shown("claim 0") && shown("claim 50"), "a LIKELY finding was left out");
    assert.equal(
      Array.from({ length: 14 }, (_, i) => shown(`dust ${i} 0`)).filter(Boolean).length,
      10,
    );
    assert.ok(shown("dust 13 0") && !shown("dust 0 0"), "the newest findings come first");
    assert.match(stdout, /\b4\b.*--json/s, "it does not say how many were left out");
  });

  test("a rate limit and a lost page are retried", { timeout: 60_000 }, async () => {
    const quick = [70_000, 70_040].map((at, i) => payment({ tx: `quick ${i}`, at }));
    const fail = (n) =>
      n === 1
        ? { status: 429, headers: { "retry-after": "1" } }
        : n === 2
          ? { status: 503 }
          : undefined;
    const { code, report } = await scan([...payouts(30), ...quick], { fail });
    assert.equal(code, 1);
    assert.equal(report.checked, 32);
  });

  test("a history that cannot be read is never called clean", { timeout: 90_000 }, async () => {
    const fail = (n) => (n > 1 ? { status: 500 } : undefined);
    const { code, stdout } = await scan(payouts(450), { fail });
    assert.equal(code, 2);
    assert.doesNotMatch(stdout, /"findings":\s*\[\]/);
  });

  test("an empty history is only clean if the server knows the account", async () => {
    const known = await scan([]);
    assert.deepEqual([known.code, known.report.checked], [0, 0]);
    // The history comes first, the account second.
    const unknown = await scan([], { fail: (request) => request === 2 && { status: 404 } });
    assert.equal(unknown.code, 2);
  });

  test("a wrong or unknown address is refused", async () => {
    const wrong = await scan([], { address: "GABC" });
    assert.equal(wrong.code, 2);
    assert.deepEqual(
      wrong.requests.filter((path) => path !== "/"),
      [],
    );
    assert.equal((await scan([], { address: account("nobody") })).code, 2);
  });

  test("text for people names the evidence and hides control characters", async () => {
    const nasty = "\u001b[2Jpaid\u0007\u202e";
    const twice = [0, 50].map((at, i) =>
      payment({ tx: `nasty ${i}`, at: 80_000 + at, memo: text(nasty) }),
    );
    const { code, stdout, stderr } = await scan([...payouts(30), ...twice], { json: false });
    assert.equal(code, 1);
    assert.match(stdout, /LIKELY/);
    assert.match(stdout, /paid/);
    for (const i of [0, 1]) assert.ok(stdout.includes(hashOf(`nasty ${i}`)));
    assert.doesNotMatch(stdout + stderr, /[[\p{Cc}\p{Cf}]--[\n\r]]/v);
  });

  test("scan finds the double payment that algol test caused", LIVE, async () => {
    const { trial } = await runTrial("drop-send", [
      "node",
      "acceptance/fixtures/horizon.mjs",
      "naive",
    ]);
    assert.equal(trial.verdict, "DOUBLE_PAID");
    const { code, stdout } = await algol([
      "scan",
      trial.payer,
      "--horizon",
      "https://horizon-testnet.stellar.org",
      "--json",
    ]);
    assert.equal(code, 1);
    const [finding] = JSON.parse(stdout).findings;
    assert.equal(finding.level, "POSSIBLE");
    assert.deepEqual(finding.payments.map((p) => p.hash).sort(), [...trial.txHashes].sort());
  });
});
