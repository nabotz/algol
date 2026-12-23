// Acceptance tests for task 008. Workers must not edit this folder.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import {
  LIVE,
  PUBLIC,
  algol,
  assertLedgerAgrees,
  runTrial,
  startPublicNetwork,
  startRelay,
} from "./helpers.mjs";

const APP = ["node", "acceptance/fixtures/asset.mjs"];
const ISSUED = /^USDC:(G[A-Z2-7]{55})$/;
const folder = mkdtempSync(join(tmpdir(), "algol-asset-"));
after(() => rmSync(folder, { recursive: true, force: true }));

describe("assets on Testnet", { concurrency: 4 }, () => {
  test("USDC is paid twice when a reply is lost, and the report says so", LIVE, async () => {
    const file = join(folder, "usdc.html");
    const { code, trial } = await runTrial("drop-send", ["node", "examples/naive.mjs"], {
      options: ["--asset", "USDC", "--report", file],
    });
    assert.deepEqual([trial.verdict, trial.paid, code], ["DOUBLE_PAID", 2, 1], trial.reason);
    const [, issuer] = ISSUED.exec(trial.asset) ?? assert.fail(`asset: ${trial.asset}`);
    assert.ok(![trial.payer, trial.recipient].includes(issuer));
    await assertLedgerAgrees(trial);

    const page = readFileSync(file, "utf8");
    const text = page
      .replace(/<style[\s\S]*?<\/style>/, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ");
    assert.ok(
      text.includes("20 USDC instead of 10 USDC") && text.includes("2 payments, 20 USDC"),
      text,
    );
    assert.doesNotMatch(text, /XLM/);
    assert.ok(!page.includes(issuer), "the issuer is shown");
  });

  test("the safe example pays USDC once, in every trial of one run", LIVE, async () => {
    const { code, stdout, stderr } = await algol([
      "test",
      "--asset",
      "USDC",
      "--fault",
      "none",
      "--fault",
      "drop-send",
      "--json",
      "--",
      "node",
      "examples/safe.mjs",
    ]);
    const { trials } = JSON.parse(stdout);
    assert.equal(trials.length, 2, stderr);
    for (const trial of trials) {
      assert.deepEqual([trial.verdict, trial.paid], ["PASS", 1], trial.reason);
      assert.match(trial.asset, ISSUED);
      await assertLedgerAgrees(trial);
    }
    assert.equal(code, 0);
  });

  test("a long code works, and the payer can afford every mistake", LIVE, async () => {
    const { code, trial } = await runTrial("none", [...APP, "three-times"], {
      options: ["--asset", "PAYROLLTOKEN"],
    });
    assert.deepEqual([trial.verdict, trial.paid, code], ["DOUBLE_PAID", 3, 1], trial.reason);
    assert.match(trial.asset, /^PAYROLLTOKEN:G[A-Z2-7]{55}$/);
    await assertLedgerAgrees(trial);
  });

  test("XLM instead of USDC proves nothing", LIVE, async () => {
    const { code, trial } = await runTrial("none", [...APP, "xlm"], {
      options: ["--asset", "USDC"],
    });
    assert.deepEqual([trial.verdict, code], ["UNKNOWN", 2]);
    assert.match(trial.reason, /10\.0000000 USDC/);
    assert.match(trial.reason, /STELLAR_ASSET_ISSUER/);
  });

  test("an app with a fixed issuer gets a hint about the asset", LIVE, async () => {
    const { code, trial } = await runTrial("none", [...APP, "own-issuer"], {
      options: ["--asset", "USDC"],
    });
    assert.deepEqual([trial.verdict, trial.paid, code], ["NOT_PAID", 0, 2], trial.reason);
    assert.deepEqual(
      trial.runs.map((run) => run.exitCode),
      [5, 5],
      "the payment did not fail for the reason this test is about",
    );
    assert.match(trial.reason, /asset/i);
  });

  for (const options of [[], ["--asset", "xlm"], ["--asset", "native"]]) {
    test(`an app that should pay XLM never sees an issuer ${options.join(" ")}`, LIVE, async () => {
      const check =
        "process.exit(process.env.STELLAR_ASSET_CODE === 'XLM' && !('STELLAR_ASSET_ISSUER' in process.env) ? 7 : 8)";
      const { trial } = await runTrial("none", ["node", "-e", check], {
        env: { STELLAR_ASSET_CODE: "OLD", STELLAR_ASSET_ISSUER: "GOLD" },
        options,
      });
      assert.equal(trial.runs[0].exitCode, 7);
      assert.equal(trial.asset, "XLM");
    });
  }

  test("lost replies to Algol's own questions cost time, not the verdict", LIVE, async () => {
    // The app talks to Horizon only, so every RPC request here is Algol's. Horizon's first page is its network check.
    const rpc = await startRelay(
      "https://soroban-testnet.stellar.org",
      (name, count) => name !== "getNetwork" && count % 2 === 1,
    );
    const horizon = await startRelay(
      "https://horizon-testnet.stellar.org",
      (name, count) => name === "GET /" && count % 2 === 0,
    );
    try {
      const { code, trial } = await runTrial("none", [...APP, "three-times"], {
        options: ["--asset", "USDC", "--rpc", rpc.url, "--horizon", horizon.url],
      });
      assert.deepEqual([trial.verdict, trial.paid, code], ["DOUBLE_PAID", 3, 1], trial.reason);
      assert.deepEqual(Object.keys(rpc.lost).sort(), [
        "getLedgerEntries",
        "getTransaction",
        "sendTransaction",
      ]);
      assert.ok(horizon.lost["GET /"] >= 1);
      await assertLedgerAgrees(trial);
    } finally {
      rpc.close();
      horizon.close();
    }
  });
});

test("an invalid code is refused before anything else happens", { timeout: 60_000 }, async () => {
  const fake = await startPublicNetwork(({ id }) => ({
    jsonrpc: "2.0",
    id,
    result: { passphrase: PUBLIC, protocolVersion: "27" },
  }));
  try {
    for (const asset of ["", "US DC", "USDC:GABC", "THIRTEENCHARS"]) {
      const { code, stderr } = await algol([
        "test",
        "--asset",
        asset,
        "--rpc",
        fake.url,
        "--",
        "node",
        "-e",
        "console.error('COMMAND RAN')",
      ]);
      assert.equal(code, 2, asset);
      assert.match(stderr, /--asset/, asset);
      assert.doesNotMatch(stderr, /COMMAND RAN/);
    }
    assert.deepEqual(fake.requests, []);
  } finally {
    fake.close();
  }
});

test("the README explains the asset", () => {
  const readme = readFileSync("README.md", "utf8");
  for (const word of [
    "--asset USDC",
    "STELLAR_ASSET_CODE",
    "STELLAR_ASSET_ISSUER",
    "new Asset(",
    "Circle",
  ])
    assert.ok(readme.includes(word), `${word} is missing`);
});
