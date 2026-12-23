import assert from "node:assert/strict";
import { test } from "node:test";
import { account, payment, startHorizon } from "../acceptance/fake-horizon.mjs";
import { algol } from "../acceptance/helpers.mjs";
import { history } from "../dist/history.js";

async function scan(records, limit = records.length) {
  const address = account("payer");
  const horizon = await startHorizon(address, records);
  try {
    const result = await algol([
      "scan",
      address,
      "--horizon",
      horizon.url,
      "--limit",
      String(limit),
      "--json",
    ]);
    assert.notEqual(result.code, 2, result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    horizon.close();
  }
}

test("a null Horizon root cannot identify the network", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json(null));
  await assert.rejects(history(new URL("https://horizon.invalid"), account("payer"), 10), {
    message: "Horizon did not identify its network.",
  });
});

test("an incomplete Horizon page cannot be reported as a clean scan", async (t) => {
  const address = account("payer");
  const outgoing = payment({ tx: "payout", at: 0 });
  const page = (record) => ({ _embedded: { records: [record] } });
  const replies = [
    [{}, "Horizon did not return payment records."],
    [page(null), "Horizon returned an incomplete operation."],
    [page(outgoing), "Horizon returned an incomplete payment."],
    [{ _embedded: { records: {} } }, "Horizon did not return payment records."],
    [
      page({ ...outgoing, transaction_successful: "false" }),
      "Horizon returned an incomplete operation.",
    ],
    [
      page({ ...outgoing, transaction: { memo_type: "text" } }),
      "Horizon returned an incomplete payment.",
    ],
    [
      page({ ...outgoing, amount: "1.00", transaction: { memo_type: "none" } }),
      "Horizon returned an incomplete payment.",
    ],
  ];
  let records;
  t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(url.pathname === "/" ? { network_passphrase: "Testnet" } : records),
  );
  for (const [body, message] of replies) {
    records = body;
    await assert.rejects(history(new URL("https://horizon.invalid"), address, 10), { message });
  }
});

test("ten memo transactions with 80% unique qualify, even at exactly 24 hours and the record limit", async () => {
  const singles = Array.from({ length: 8 }, (_, at) =>
    payment({ tx: `sale ${at}`, at, memo: ["id", String(at)] }),
  );
  const batch = (tx, at, recipients) =>
    recipients.map((to) => payment({ tx, at, to, memo: ["text", "payroll"] }));
  const report = await scan([
    ...singles,
    ...batch("a", 10, ["a", "b"]),
    ...batch("b", 86_410, ["b", "a"]),
  ]);
  assert.equal(report.reachedEnd, true);
  assert.deepEqual(
    report.findings.map((f) => [f.level, f.gapSeconds]),
    [
      ["LIKELY", 86_400],
      ["LIKELY", 86_400],
    ],
  );
});

test("five quick gaps across separate bursts count; the sixth makes the whole pattern routine", async () => {
  const records = [0, 300, 600, 1200, 1500, 1800, 2100, 2400].map((at) =>
    payment({ tx: `tip ${at}`, at, amount: "0.0000001" }),
  );
  const report = await scan(records.slice(0, -1));
  assert.deepEqual(
    report.findings.map((f) => f.extra),
    ["0.0000003", "0.0000002"],
  );
  assert.deepEqual((await scan(records)).findings, []);
});

test("an ignored operation at the cutoff does not exclude the preceding outgoing transaction", async () => {
  const report = await scan(
    [
      payment({ tx: "unread", at: 0 }),
      payment({ tx: "incoming", at: 1, from: account("other"), to: "payer" }),
      payment({ tx: "first", at: 2 }),
      payment({ tx: "next", at: 3 }),
    ],
    3,
  );
  assert.equal(report.reachedEnd, false);
  assert.equal(report.checked, 2);
  assert.equal(report.findings[0].level, "POSSIBLE");
});
