// Acceptance tests for task 012. Workers must not edit this folder.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { LIVE, algol, runTrial, startPublicNetwork } from "./helpers.mjs";

const folder = mkdtempSync(join(tmpdir(), "algol-cli-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const TESTNET = "Test SDF Network ; September 2015";
const FAULTS = ["none", "drop-before", "drop-send", "hide-status", "crash"];
const COMMANDS = ["algol test [OPTIONS] -- COMMAND", "algol scan ADDRESS", "--version", "Stellar"];

describe("help", { concurrency: 4 }, () => {
  for (const [args, words] of [
    [["--help"], COMMANDS],
    [["-h"], COMMANDS],
    [
      ["test", "--help"],
      ["--fault", ...FAULTS, "--asset", "XLM", "--timeout", "120", "--report", "--json", "-- "],
    ],
    [["test", "--fault", "none", "-h"], ["--fault"]],
    [
      ["scan", "--help"],
      ["ADDRESS", "--horizon", "https://horizon.stellar.org", "--limit", "1000", "--json"],
    ],
  ]) {
    test(`algol ${args.join(" ")}`, async () => {
      const { code, stdout, stderr } = await algol(args);
      assert.equal(code, 0, stderr);
      assert.equal(stderr, "");
      for (const word of words) assert.ok(stdout.includes(word), `${word} is missing`);
      for (const line of stdout.split("\n")) assert.ok(line.length <= 100, `too wide: ${line}`);
    });
  }

  test("--version prints the version and nothing else", async () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    const { code, stdout } = await algol(["--version"]);
    assert.deepEqual([code, stdout.trim()], [0, version]);
  });

  for (const [args, hint] of [
    [[], /algol test/],
    [["tset", "--", "node", "pay.mjs"], /tset[\s\S]*--help/],
    [["test"], /--help/],
    [["test", "--"], /--help/],
    [["test", "node", "pay.mjs"], /(?<![\w-])--(?![\w-])[\s\S]*--help/],
    [["test", "--falt", "none", "--", "node", "pay.mjs"], /--falt[\s\S]*--help/],
    [["scan"], /--help/],
    [["scan", "--limt", "5"], /--limt[\s\S]*--help/],
  ]) {
    test(`a mistake gets a short answer on stderr: algol ${args.join(" ")}`, async () => {
      const { code, stdout, stderr } = await algol(args);
      assert.deepEqual([code, stdout], [2, ""]);
      assert.match(stderr, hint);
      assert.doesNotMatch(stderr, /positional|place it at the end of the command|\n\s+at /);
    });
  }

  test("a mistake with --json still prints one object, also without --", async () => {
    for (const rest of [[], ["--falt", "none", "--", "node", "pay.mjs"]]) {
      const { code, stdout, stderr } = await algol(["test", "--json", ...rest]);
      assert.equal(code, 2);
      const { version, trials, error } = JSON.parse(stdout);
      assert.deepEqual([version, trials], [1, []]);
      assert.ok(error);
      assert.match(stderr, /--help/);
    }
  });

  test("a --help after -- belongs to the command", LIVE, async () => {
    const check = "process.exit(process.argv.slice(1).join() === '--help,-h' ? 7 : 8)";
    const { trial } = await runTrial("none", ["node", "-e", check, "--", "--help", "-h"]);
    assert.equal(trial.runs[0].exitCode, 7);
  });

  test("the README and the help know the same options", async () => {
    const flags = (text) => [...text.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map(([name]) => name);
    const shown = new Set(["--help", "--version"]);
    for (const command of ["test", "scan"]) {
      for (const name of flags((await algol([command, "--help"])).stdout)) shown.add(name);
    }
    // The README also runs npm and node.
    const others = ["--prefix", "--test", "--test-concurrency"];
    const readme = new Set(
      flags(readFileSync("README.md", "utf8")).filter((name) => !others.includes(name)),
    );
    assert.deepEqual(
      [...readme].filter((name) => !shown.has(name)),
      [],
      "only in the README",
    );
    assert.deepEqual(
      [...shown].filter((name) => !readme.has(name) && name !== "--version"),
      [],
      "only in the help",
    );
  });
});

describe("a server that cannot be reached is named", { concurrency: 3 }, () => {
  const testnet = () => ({ jsonrpc: "2.0", id: 1, result: { passphrase: TESTNET } });
  for (const [server, problem] of [
    ["RPC", "refuses"],
    ["RPC", "never answers"],
    ["RPC", "is a website"],
    ["Horizon", "refuses"],
    ["Horizon", "is a website"],
  ]) {
    test(`${server} ${problem}`, { timeout: 60_000 }, async () => {
      const target = createServer((_, response) => {
        if (problem === "is a website") response.end("<html></html>");
      });
      await new Promise((ready) => target.listen(0, "127.0.0.1", ready));
      const url = `http://127.0.0.1:${target.address().port}`;
      if (problem === "refuses") await new Promise((closed) => target.close(closed));
      const rpc = await startPublicNetwork(testnet);
      try {
        const servers = server === "RPC" ? ["--rpc", url] : ["--rpc", rpc.url, "--horizon", url];
        const { code, stderr } = await algol(["test", ...servers, "--", "node", "-e", "0"]);
        assert.equal(code, 2);
        const option = `--${server.toLowerCase()}`;
        assert.match(stderr, new RegExp(`^Could not reach .*${server}.*${option}.*\n$`));
      } finally {
        rpc.close();
        target.close();
        target.closeAllConnections();
      }
    });
  }
});

// Node cannot send Ctrl+C to another process on Windows, so raise the signal inside Algol there.
const RAISE = `data:text/javascript,${encodeURIComponent(`
  import { existsSync, readFileSync } from "node:fs";
  const timer = setInterval(() => {
    if (!existsSync(process.env.RAISE_FILE)) return;
    clearInterval(timer);
    for (const name of readFileSync(process.env.RAISE_FILE, "utf8").split(" "))
      if (!process.emit(name, name)) process.exit(99);
  }, 50);
  timer.unref();
`)}`;

const APP = `
  const { spawn } = require("node:child_process");
  const { writeFileSync } = require("node:fs");
  const wait = "setInterval(() => {}, 1000)";
  const child = spawn(process.execPath, ["-e", wait], { stdio: "inherit" });
  writeFileSync(process.env.PID_FILE, JSON.stringify([process.pid, child.pid]));
  eval(wait);`;

async function until(check, seconds) {
  for (const end = Date.now() + seconds * 1_000; Date.now() < end; await sleep(50))
    if (check()) return true;
  return check();
}

function gone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

/** Starts Algol in a folder of its own, with something in .algol that is none of its business. */
function start(name, options, command) {
  const cwd = mkdtempSync(join(folder, `${name}-`));
  mkdirSync(join(cwd, ".algol"));
  writeFileSync(join(cwd, ".algol", "keep.txt"), "not yours");
  const files = { PID_FILE: join(cwd, "pids.json"), RAISE_FILE: join(cwd, "raise") };
  const child = spawn(
    process.execPath,
    [
      "--import",
      RAISE,
      resolve("dist/cli.js"),
      "test",
      "--report",
      "report.html",
      ...options,
      "--",
      ...command,
    ],
    { cwd, env: { ...process.env, ...files }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const output = { stdout: "", stderr: "" };
  for (const stream of ["stdout", "stderr"])
    child[stream].on("data", (chunk) => (output[stream] += chunk));
  const closed = new Promise((done) => child.on("close", (code, by) => done({ code, by })));
  return {
    ...files,
    output,
    stdout: child.stdout,
    async stop(signal, expected, times = 1) {
      const began = Date.now();
      if (process.platform === "win32") {
        writeFileSync(files.RAISE_FILE, Array(times).fill(signal).join(" "));
      } else {
        for (let i = 0; i < times; i++, await sleep(4)) child.kill(signal);
      }
      assert.deepEqual(await closed, { code: expected, by: null }, output.stderr);
      assert.ok(Date.now() - began < 5_000, "it took too long to stop");
      assert.deepEqual(readdirSync(join(cwd, ".algol")), ["keep.txt"]);
      assert.match(output.stderr, /stopped|interrupted/i);
      assert.doesNotMatch(output.stderr, /\n\s+at /, "a stack trace");
      assert.match(readFileSync(join(cwd, "report.html"), "utf8"), /stopped|interrupted/i);
      return began;
    },
  };
}

describe("stopping Algol", { concurrency: 4 }, () => {
  for (const [signal, expected] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ]) {
    test(`${signal} stops the app with its children and clears up`, LIVE, async () => {
      const algol = start(signal, ["--fault", "none"], [process.execPath, "-e", APP]);
      assert.ok(
        await until(() => existsSync(algol.PID_FILE), 90),
        `the app never started: ${algol.output.stderr}`,
      );
      await sleep(300);
      const pids = JSON.parse(readFileSync(algol.PID_FILE, "utf8"));
      const began = await algol.stop(signal, expected);
      const left = 5 - (Date.now() - began) / 1_000;
      assert.ok(await until(() => pids.every(gone), left), "the app or its child survived");
      assert.equal(algol.output.stdout, "");
    });
  }

  // Wrappers such as cross-env pass Ctrl+C on to a command that got it from the terminal too.
  test("the same signal twice in a row does not cut the clean-up short", LIVE, async () => {
    const algol = start("twice", ["--fault", "none"], [process.execPath, "-e", APP]);
    assert.ok(await until(() => existsSync(algol.PID_FILE), 90), algol.output.stderr);
    await sleep(300);
    await algol.stop("SIGINT", 130, 2);
  });

  // As in `algol test --json | tee log`: Ctrl+C ends tee first.
  test("a reader that is gone does not turn a stop into a crash", LIVE, async () => {
    const algol = start("reader", ["--fault", "none", "--json"], [process.execPath, "-e", APP]);
    assert.ok(await until(() => existsSync(algol.PID_FILE), 90), algol.output.stderr);
    algol.stdout.destroy();
    await sleep(300);
    await algol.stop("SIGINT", 130);
  });

  test(
    "a stop during setup never starts the app, and --json still prints one object",
    LIVE,
    async () => {
      // The accounts never show up here, so Algol waits for them until it is stopped.
      const rpc = await startPublicNetwork(({ id, method }) => ({
        jsonrpc: "2.0",
        id,
        result:
          method === "getNetwork"
            ? { passphrase: TESTNET, protocolVersion: "27" }
            : { entries: [], latestLedger: 1 },
      }));
      const horizon = await startPublicNetwork(() => ({
        network_passphrase: TESTNET,
        history_latest_ledger: 1,
      }));
      try {
        const options = ["--fault", "none", "--json", "--rpc", rpc.url, "--horizon", horizon.url];
        const algol = start("setup", options, [process.execPath, "-e", APP]);
        assert.ok(
          await until(() => rpc.requests.includes("getLedgerEntries"), 90),
          algol.output.stderr,
        );
        await algol.stop("SIGINT", 130);
        assert.equal(existsSync(algol.PID_FILE), false, "the app ran");
        const { version, network, trials, error } = JSON.parse(algol.output.stdout);
        assert.deepEqual([version, network, trials], [1, TESTNET, []]);
        assert.match(error, /stopped|interrupted/i);
      } finally {
        rpc.close();
        horizon.close();
      }
    },
  );
});
