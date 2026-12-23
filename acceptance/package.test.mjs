// Acceptance tests for tasks 006 and 010. Workers must not edit this folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { account, payment, startHorizon } from "./fake-horizon.mjs";
import { LIVE, algol, assertLedgerAgrees, runTrial } from "./helpers.mjs";

const folder = mkdtempSync(join(tmpdir(), "algol-package-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const npm = (args, cwd) => {
  // A shell is needed for npm on Windows. Every argument here is a constant or a path without spaces.
  const result = spawnSync("npm", args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const readme = readFileSync("README.md", "utf8").replaceAll("\r\n", "\n");
const prose = readme.replace(/```[\s\S]*?```/g, "");

test("the package installs and holds only what a user needs", { timeout: 180_000 }, async () => {
  const [{ filename, files }] = JSON.parse(
    npm(["pack", "--json", "--pack-destination", folder], process.cwd()),
  );
  const paths = files.map((file) => file.path);
  for (const path of paths) assert.match(path, /^(dist\/.*\.js|README\.md|LICENSE|package\.json)$/);
  for (const path of ["dist/cli.js", "README.md", "LICENSE"])
    assert.ok(paths.includes(path), `${path} is missing`);

  const app = join(folder, "app");
  mkdirSync(app);
  npm(["init", "-y"], app);
  npm(["install", "--no-audit", "--no-fund", `../${filename}`], app);
  const horizon = await startHorizon(account("payer"), [payment({ tx: "one", at: 0 })]);
  try {
    // Not spawnSync: the fake server lives in this process.
    const cli = join(app, "node_modules", "algol", "dist", "cli.js");
    const { code, stdout } = await algol(
      ["scan", account("payer"), "--horizon", horizon.url, "--json"],
      {},
      cli,
    );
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
    const links = [...readme.matchAll(/\]\(([^)\s]+)\)/g)]
      .map(([, link]) => link)
      .filter((link) => !/^(https?:|#)/.test(link));
    assert.ok(links.length > 3);
    for (const link of links) assert.ok(existsSync(link.split("#")[0]), `${link} does not exist`);
    const headings = [...prose.matchAll(/^#+ (.+)$/gm)].map(([, text]) =>
      text
        .toLowerCase()
        .replace(/[^\w\s-]/g, "")
        .trim()
        .replace(/\s/g, "-"),
    );
    for (const [, anchor] of readme.matchAll(/\]\(#([^)]+)\)/g))
      assert.ok(headings.includes(anchor), `#${anchor} does not exist`);
  });

  test("covers every option, fault, verdict and variable", () => {
    const source = readdirSync("src", { recursive: true })
      .filter((name) => name.endsWith(".ts"))
      .map((name) => readFileSync(join("src", name), "utf8"))
      .join("\n");
    const options = [...source.matchAll(/^\s+(\w+): \{ type: "(?:string|boolean)"/gm)].map(
      ([, name]) => `--${name}`,
    );
    assert.ok(options.length >= 7);
    const words = [
      ...options,
      "drop-before",
      "drop-send",
      "hide-status",
      "crash",
      "LIKELY",
      "POSSIBLE",
      "PASS",
      "DOUBLE_PAID",
      "FALSE_FAILURE",
      "FALSE_SUCCESS",
      "NOT_PAID",
      "UNKNOWN",
      "STELLAR_RPC_URL",
      "STELLAR_HORIZON_URL",
      "STELLAR_NETWORK_PASSPHRASE",
      "STELLAR_SECRET",
      "STELLAR_DESTINATION",
      "STELLAR_AMOUNT",
      "STELLAR_ASSET_CODE",
      "STELLAR_ASSET_ISSUER",
      "STATE_DIR",
      "sequenceDiagram",
      "upload-artifact",
      "always()",
    ];
    for (const word of words) assert.ok(readme.includes(word), `${word} is missing`);
  });

  test("shows a report, and holds no key", () => {
    const [, alt, image] =
      /!\[([^\]]{20,})\]\((docs\/images\/report\.png)\)/.exec(readme) ??
      assert.fail("no screenshot with alt text");
    assert.ok(alt && existsSync(image));
    assert.doesNotMatch(readme, /\bS[A-Z2-7]{55}\b/);
    assert.doesNotMatch(
      prose,
      /\b(first|only) (tool|project|one) (that|to)\b|revolutionary|seamless|blazing/i,
    );
  });
});

test("the README says who it is for and how to run it", () => {
  assert.match(readme, /^\*\*Who it's for:\*\* /m);
  const [, section] =
    /^## How to run\n([\s\S]*?)^## /m.exec(readme) ??
    assert.fail("there is no section called How to run");
  const [setup, demo] = [...section.matchAll(/```sh\n([\s\S]*?)```/g)].map(([, text]) =>
    text.trim().split("\n"),
  );
  assert.deepEqual(setup, ["git clone https://github.com/nabotz/algol.git", "cd algol", "npm ci"]);
  assert.equal(demo.length, 1, "the demo must be one command in a block of its own");
  assert.match(section, /environment variable/i);
  assert.doesNotMatch(readme, /quick start/i);
});

describe("commands print the verdicts that the README shows", { concurrency: 3 }, () => {
  const verdicts = (text) => text.split("\n").filter((line) => /^[\w-]+: [A-Z_]+ \(/.test(line));
  const samples = [...readme.matchAll(/```sh\n([^\n]+)\n```\s+```text\n([\s\S]*?)```/g)]
    .map(([, command, output]) => ({ command, expected: verdicts(output) }))
    .filter(({ expected }) => expected.length);
  test("for all three examples", () => {
    for (const name of ["naive", "safe", "late"]) {
      assert.ok(
        samples.some(({ command }) => command.endsWith(` -- node examples/${name}.mjs`)),
        `${name}.mjs has no command with its output`,
      );
    }
  });
  for (const { command, expected } of samples) {
    test(command, LIVE, async () => {
      const [node, cli, ...args] = command.split(" ");
      assert.deepEqual([node, cli], ["node", "dist/cli.js"]);
      const { code, stdout } = await algol(args);
      assert.deepEqual(verdicts(stdout), expected);
      assert.equal(code, expected.every((line) => line.includes(": PASS (")) ? 0 : 1);
    });
  }
});

describe("the late example", { concurrency: 3 }, () => {
  // Its only mistake is when it saves, so it passes as long as its error handler can run.
  const env = { POLL_SECONDS: "15" };
  for (const fault of ["none", "drop-before", "drop-send", "hide-status"]) {
    test(`pays once under ${fault}`, LIVE, async () => {
      const { code, trial } = await runTrial(fault, ["node", "examples/late.mjs"], { env });
      assert.deepEqual([trial.verdict, trial.paid, code], ["PASS", 1, 0], trial.reason);
    });
  }
  test("pays twice in a token when it crashes", LIVE, async () => {
    const { code, trial } = await runTrial("crash", ["node", "examples/late.mjs"], {
      env,
      options: ["--asset", "USDC"],
    });
    assert.deepEqual([trial.verdict, trial.paid, code], ["DOUBLE_PAID", 2, 1], trial.reason);
    await assertLedgerAgrees(trial);
  });
});

test("the safe example stands on its own", () => {
  const source = readFileSync("examples/safe.mjs", "utf8");
  assert.doesNotMatch(source, /\bdist\//);
  for (const [, path] of source.matchAll(/from "(\.[^"]+)"/g))
    assert.ok(existsSync(resolve(dirname("examples/safe.mjs"), path)));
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

test("the CI example works in somebody else's project", LIVE, () => {
  const [, yaml] = /```ya?ml\n([\s\S]*?)```/.exec(readme);
  const steps = [...yaml.matchAll(/^\s*- run: (.+)$/gm)].map(([, command]) => command);
  // Only the address of Algol and the number of trials differ from what a reader would run.
  assert.ok(
    steps.some((command) => command.includes("https://github.com/nabotz/algol")),
    "the example must fetch Algol",
  );
  assert.ok(
    steps.some((command) => command.endsWith(" -- node pay.mjs")),
    "the example must run the reader's own command",
  );

  const app = join(folder, "payout-app");
  mkdirSync(app);
  npm(["init", "-y"], app);
  npm(["install", "--package-lock-only", "@stellar/stellar-sdk"], app);
  copyFileSync("examples/safe.mjs", join(app, "pay.mjs"));
  copyFileSync("examples/payment.mjs", join(app, "payment.mjs"));
  for (const step of steps) {
    const command = step
      .replace(/https:\/\/github\.com\/nabotz\/algol(\.git)?/, `"${process.cwd()}"`)
      .replace(" -- ", " --fault none -- ");
    const { status, stdout, stderr } = spawnSync(command, {
      cwd: app,
      encoding: "utf8",
      shell: true,
    });
    assert.equal(status, 0, `${command}\n${stdout}\n${stderr}`);
  }
  assert.ok(
    existsSync(join(app, /path: (\S+)/.exec(yaml)[1])),
    "the uploaded report does not exist",
  );
});

test("CI runs on three systems with read-only rights", () => {
  const systems = { "ci.yml": ["ubuntu", "windows"], "macos.yml": ["macos"] };
  for (const [file, names] of Object.entries(systems)) {
    const workflow = readFileSync(join(".github/workflows", file), "utf8");
    for (const word of [...names, "timeout-minutes", "contents: read", "workflow_dispatch"]) {
      assert.ok(workflow.includes(word), `${word} is missing in ${file}`);
    }
    assert.doesNotMatch(workflow, /pull_request_target|secrets\./);
    assert.match(
      workflow,
      /push:\s+branches: \[main\]/,
      "a push to a pull request would run everything twice",
    );
    assert.doesNotMatch(workflow, /^\s+needs:/m, "a missing machine would skip other jobs");
    assert.equal(
      workflow.includes("macos"),
      file === "macos.yml",
      "a missing macOS machine would mark CI as failed",
    );
  }
});
