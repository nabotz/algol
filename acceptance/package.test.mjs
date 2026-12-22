// Acceptance tests for task 006. Workers must not edit this folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { account, payment, startHorizon } from "./fake-horizon.mjs";
import { LIVE, algol, runTrial } from "./helpers.mjs";

const folder = mkdtempSync(join(tmpdir(), "algol-package-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const npm = (args, cwd) => {
  // A shell is needed for npm on Windows. Every argument here is a constant or a path without spaces.
  const result = spawnSync("npm", args, { cwd, encoding: "utf8", shell: process.platform === "win32" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const readme = readFileSync("README.md", "utf8");
const prose = readme.replace(/```[\s\S]*?```/g, "");

test("the package installs and holds only what a user needs", { timeout: 180_000 }, async () => {
  const [{ filename, files }] = JSON.parse(npm(["pack", "--json", "--pack-destination", folder], process.cwd()));
  const paths = files.map((file) => file.path);
  for (const path of paths) assert.match(path, /^(dist\/.*\.js|README\.md|LICENSE|package\.json)$/);
  for (const path of ["dist/cli.js", "README.md", "LICENSE"]) assert.ok(paths.includes(path), `${path} is missing`);

  const app = join(folder, "app");
  mkdirSync(app);
  npm(["init", "-y"], app);
  npm(["install", "--no-audit", "--no-fund", `../${filename}`], app);
  const horizon = await startHorizon(account("payer"), [payment({ tx: "one", at: 0 })]);
  try {
    // Not spawnSync: the fake server lives in this process.
    const cli = join(app, "node_modules", "algol", "dist", "cli.js");
    const { code, stdout } = await algol(["scan", account("payer"), "--horizon", horizon.url, "--json"], {}, cli);
    assert.equal(code, 0);
    assert.equal(JSON.parse(stdout).checked, 1);
  } finally {
    horizon.close();
  }
  const bin = readdirSync(join(app, "node_modules", ".bin"));
  assert.ok(bin.includes("algol"), "the algol command is missing");
});

describe("README", () => {
  test("links to files that exist", () => {
    const links = [...readme.matchAll(/\]\(([^)\s]+)\)/g)].map(([, link]) => link).filter((link) => !/^(https?:|#)/.test(link));
    assert.ok(links.length > 3);
    for (const link of links) assert.ok(existsSync(link.split("#")[0]), `${link} does not exist`);
    const headings = [...prose.matchAll(/^#+ (.+)$/gm)].map(([, text]) => text.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-"));
    for (const [, anchor] of readme.matchAll(/\]\(#([^)]+)\)/g)) assert.ok(headings.includes(anchor), `#${anchor} does not exist`);
  });

  test("covers every option, fault, verdict and variable", () => {
    const cli = readFileSync("src/cli.ts", "utf8") + readFileSync("src/scan.ts", "utf8");
    const options = [...cli.matchAll(/^\s+(\w+): \{ type: "/gm)].map(([, name]) => `--${name}`);
    assert.ok(options.length >= 7);
    const words = [
      ...options, "drop-before", "drop-send", "hide-status", "LIKELY", "POSSIBLE",
      "PASS", "DOUBLE_PAID", "FALSE_FAILURE", "FALSE_SUCCESS", "NOT_PAID", "UNKNOWN",
      "STELLAR_RPC_URL", "STELLAR_HORIZON_URL", "STELLAR_NETWORK_PASSPHRASE", "STELLAR_SECRET", "STELLAR_DESTINATION", "STELLAR_AMOUNT", "STATE_DIR",
      "sequenceDiagram", "upload-artifact", "always()",
    ];
    for (const word of words) assert.ok(readme.includes(word), `${word} is missing`);
  });

  test("shows a report, and holds no key", () => {
    const [, alt, image] = /!\[([^\]]{20,})\]\((docs\/images\/report\.png)\)/.exec(readme) ?? assert.fail("no screenshot with alt text");
    assert.ok(alt && existsSync(image));
    assert.doesNotMatch(readme, /\bS[A-Z2-7]{55}\b/);
    assert.doesNotMatch(prose, /\b(first|only) (tool|project|one) (that|to)\b|revolutionary|seamless|blazing/i);
  });
});

test("the safe example stands on its own", () => {
  const source = readFileSync("examples/safe.mjs", "utf8");
  assert.doesNotMatch(source, /\bdist\//);
  for (const [, path] of source.matchAll(/from "(\.[^"]+)"/g)) assert.ok(existsSync(resolve(dirname("examples/safe.mjs"), path)));
});

describe("the cron example", { concurrency: 2 }, () => {
  test("pays once without a fault", LIVE, async () => {
    const { code, trial } = await runTrial("none", ["node", "examples/cron/test.mjs"]);
    assert.deepEqual([trial.verdict, trial.runs.length, code], ["PASS", 1, 0], trial.reason);
  });
  test("pays twice when a reply is lost", LIVE, async () => {
    const { code, trial } = await runTrial("drop-send", ["node", "examples/cron/test.mjs"]);
    assert.deepEqual([trial.verdict, trial.paid, code], ["DOUBLE_PAID", 2, 1], trial.reason);
  });
});

test("CI runs on three systems with read-only rights", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  for (const word of ["ubuntu", "windows", "macos", "timeout-minutes", "contents: read", "workflow_dispatch"]) {
    assert.ok(workflow.includes(word), `${word} is missing`);
  }
  assert.doesNotMatch(workflow, /pull_request_target|secrets\./);
});
