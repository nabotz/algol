import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Networks } from "@stellar/stellar-sdk";
import { a } from "./fault-server.mjs";

const preload = new URL("./stop-upstream.mjs", import.meta.url).href;
const app = `const fs = require("node:fs"); fs.appendFileSync("runs", process.pid + "\\n");`;
const submit = `${app}
  fetch(process.env.STELLAR_RPC_URL, {
    method: "POST",
    body: JSON.stringify({ method: "sendTransaction", params: { transaction: "${a.envelope}" } })
  }).finally(() => fs.writeFileSync("reply", "the app saw a reply or a cut connection"));`;
const limit = { timeout: 20_000 };

function gone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return true;
  }
}

async function until(check) {
  const end = Date.now() + 5_000;
  while (!check() && Date.now() < end) await sleep(20);
  assert.ok(check());
}

function start(
  t,
  pause,
  { faults = ["none"], script = app, fail = "", json = true, report = true } = {},
) {
  const cwd = mkdtempSync(join(tmpdir(), "algol-stop-"));
  const file = (name) => join(cwd, name);
  const read = (name) => readFileSync(file(name), "utf8");
  mkdirSync(file(".algol"));
  const kept = [];
  function keep(name) {
    writeFileSync(file(join(".algol", name)), "another test");
    kept.push(name);
  }
  keep("keep");
  const args = ["test", ...faults.flatMap((fault) => ["--fault", fault])];
  if (json) args.push("--json");
  if (report) args.push("--report", "result.html");
  const child = fork(resolve("dist/cli.js"), [...args, "--", process.execPath, "-e", script], {
    cwd,
    env: { ...process.env, PAUSE: pause, FAIL: fail },
    execArgv: ["--import", preload],
    silent: true,
  });
  const closed = once(child, "close");
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (part) => (stdout += part));
  child.stderr.setEncoding("utf8").on("data", (part) => (stderr += part));
  const waiting = Promise.race([once(child, "message"), closed]);
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    rmSync(cwd, { recursive: true, force: true });
  });

  async function finish(code) {
    assert.deepEqual(await closed, [code, null], stderr);
    const files = readdirSync(file(".algol"));
    if (fail !== "folder") assert.deepEqual(files, kept);
    for (const name of kept) assert.equal(read(join(".algol", name)), "another test");
    const html = report && fail !== "report" ? read("result.html") : "";
    return { html, stdout, stderr };
  }

  async function stop(name = "SIGINT", code = 130, twice = false) {
    const began = Date.now();
    const signal = () => (process.platform === "win32" ? child.send(name) : child.kill(name));
    signal();
    if (twice) signal();
    const result = await finish(code);
    assert.ok(Date.now() - began < 5_000, "slow stop");
    assert.match(result.stderr, /stopped/i);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
    if (report && fail !== "report") assert.match(result.html, /incomplete test[\s\S]*stopped/i);
    return result;
  }

  async function ready() {
    assert.equal((await waiting)[0], "waiting", stderr);
  }
  return { file, read, keep, ready, finish, stop, stdout: child.stdout };
}

function stopped({ stdout, html }, network) {
  const result = JSON.parse(stdout);
  assert.equal(result.version, 1);
  assert.equal(result.network, network);
  assert.match(result.error, /stopped/i);
  assert.deepEqual(result.trials, []);
  assert.doesNotMatch(html, /<section/);
}

test("a stop at the first RPC check needs neither a network nor a report", limit, async (t) => {
  const cli = start(t, "RPC", { report: false });
  await cli.ready();
  const result = await cli.stop("SIGTERM", 143);
  assert.equal(existsSync(cli.file("runs")), false);
  assert.equal(existsSync(cli.file("result.html")), false);
  stopped(result);
});

test("SIGHUP during Friendbot funding does not start the app", limit, async (t) => {
  const cli = start(t, "Friendbot", { json: false });
  await cli.ready();
  const result = await cli.stop("SIGHUP", 129);
  assert.equal(result.stdout, "");
  assert.equal(existsSync(cli.file("runs")), false);
});

for (const [fault, pause] of [
  ["none", "submission"],
  ["drop-send", "receipt"],
  ["crash", "receipt"],
]) {
  test(
    `stop while ${fault} holds a reply: no disconnect, retry or next trial`,
    limit,
    async (t) => {
      const cli = start(t, pause, { faults: [fault, "none"], script: submit });
      await cli.ready();
      const pid = Number(cli.read("runs"));
      if (fault === "crash") await until(() => gone(pid));
      else assert.equal(gone(pid), false);
      stopped(await cli.stop("SIGINT", 130, true), Networks.TESTNET);
      await until(() => gone(pid));
      assert.equal(cli.read("runs"), `${pid}\n`);
      assert.equal(cli.read("payments"), "sent\n");
      assert.equal(cli.read("funding"), "account\naccount\n");
      assert.equal(existsSync(cli.file("reply")), false, "the app saw a reply or a socket error");
    },
  );
}

test("stop between a failed first run and its retry while the proxy drains", limit, async (t) => {
  const script = `${submit} setInterval(() => { if (fs.existsSync("payments")) process.exit(7); }, 10);`;
  const cli = start(t, "submission", { script });
  await cli.ready();
  const pid = Number(cli.read("runs"));
  await until(() => gone(pid));
  stopped(await cli.stop(), Networks.TESTNET);
  assert.equal(cli.read("runs"), `${pid}\n`);
  assert.equal(cli.read("payments"), "sent\n");
});

test("a stop between trials never funds or starts the next one", limit, async (t) => {
  const cli = start(t, "printing", { faults: ["none", "crash"], json: false });
  const { stdout, stderr, html } = await cli.finish(130);
  assert.equal(stdout, "");
  assert.match(stderr, /stopped/i);
  assert.match(html, /incomplete test[\s\S]*stopped[\s\S]*data-fault="none"/i);
  assert.doesNotMatch(html, /data-fault="crash"/);
  assert.equal(cli.read("funding"), "account\naccount\n");
  assert.match(cli.read("runs"), /^\d+\n$/);
});

test(
  "stop at the second final ledger read: keep only the finished trial in JSON and HTML",
  limit,
  async (t) => {
    const cli = start(t, "ledger", { faults: ["none", "drop-send", "crash"] });
    await cli.ready();
    const { stdout, html } = await cli.stop();
    const { version, network, trials, error } = JSON.parse(stdout);
    assert.deepEqual([version, network], [1, Networks.TESTNET]);
    assert.match(error, /stopped/i);
    assert.deepEqual(
      trials.map(({ fault, verdict }) => [fault, verdict]),
      [["none", "FALSE_SUCCESS"]],
    );
    assert.deepEqual(
      [...html.matchAll(/data-fault="(.*?)"/g)].map((m) => m[1]),
      ["none"],
    );
    assert.match(cli.read("runs"), /^\d+\n\d+\n$/);
    assert.equal(cli.read("funding"), "account\n".repeat(4));
  },
);

test("a stop leaves a reused group ID and folder name alone", limit, async (t) => {
  const script = `${app}
    const path = require("node:path");
    fs.writeFileSync("previous", path.basename(path.dirname(process.env.STATE_DIR)));`;
  const cli = start(t, "next", { faults: ["none", "crash"], script });
  await cli.ready();
  cli.keep(cli.read("previous"));
  const { stdout } = await cli.stop();
  assert.deepEqual(
    JSON.parse(stdout).trials.map((trial) => trial.fault),
    ["none"],
  );
  assert.equal(existsSync(cli.file("killed")), false, "signalled a finished command's group");
});

test("a failed final report write overrides the verdict exit code with 2", limit, async (t) => {
  const script = `${app} fs.unlinkSync("result.html"); fs.mkdirSync("result.html");`;
  const cli = start(t, "finish", { script, fail: "report" });
  const { stdout, stderr } = await cli.finish(2);
  assert.equal(JSON.parse(stdout).trials[0].verdict, "FALSE_SUCCESS");
  assert.match(stderr, /could not write the test report/i);
});

for (const fail of ["tree", "folder", "report", "taskkill"]) {
  test(
    `a ${fail} cleanup error is reported without losing the other steps or exit code`,
    { ...limit, skip: fail === "taskkill" && process.platform !== "win32" },
    async (t) => {
      const cli = start(t, "submission", { script: submit, fail });
      await cli.ready();
      if (fail === "report") {
        rmSync(cli.file("result.html"));
        mkdirSync(cli.file("result.html"));
      }
      const result = await cli.stop("SIGTERM", 143);
      stopped(result, Networks.TESTNET);
      if (fail === "taskkill")
        assert.match(result.stderr, /Could not stop the whole command tree\./);
      else assert.match(result.stderr, new RegExp(`could not .*${fail}`, "i"));
      await until(() => gone(Number(cli.read("runs"))));
      assert.equal(existsSync(cli.file("reply")), false, "the app survived until disconnect");
    },
  );
}

test(
  "a closed JSON reader cannot interrupt cleanup or change the signal code",
  limit,
  async (t) => {
    const cli = start(t, "submission", { script: submit });
    await cli.ready();
    cli.stdout.destroy();
    await cli.stop();
    await until(() => gone(Number(cli.read("runs"))));
  },
);

test("a signal while printing the last text verdict cannot undo it", limit, async (t) => {
  const cli = start(t, "printing", { json: false });
  const { stdout, stderr, html } = await cli.finish(1);
  assert.match(stdout, /^none: FALSE_SUCCESS/);
  assert.equal(stderr, "");
  assert.doesNotMatch(html, /incomplete test|stopped/i);
});

for (const stage of ["printing", "saving"]) {
  test(
    `a signal while ${stage} the last verdict leaves the completed result alone`,
    limit,
    async (t) => {
      const cli = start(t, stage);
      const { stdout, stderr, html } = await cli.finish(1);
      const result = JSON.parse(stdout);
      assert.equal(result.error, undefined);
      assert.deepEqual(
        result.trials.map((trial) => trial.verdict),
        ["FALSE_SUCCESS"],
      );
      assert.equal(stderr, "");
      assert.match(html, /data-verdict="FALSE_SUCCESS"/);
      assert.doesNotMatch(html, /incomplete test|stopped/i);
    },
  );
}

for (const stdio of ["inherit", "ignore"]) {
  test(
    `stop a Unix group after the leader exits (child stdio: ${stdio})`,
    {
      ...limit,
      skip: process.platform === "win32",
    },
    async (t) => {
      const script = `${app}
      const wait = "setTimeout(() => process.exit(), 15000)";
      if (fs.existsSync("descendant")) eval(wait);
      else {
        const child = require("node:child_process").spawn(process.execPath, ["-e", wait], { stdio: "${stdio}" });
        fs.writeFileSync("descendant", String(child.pid));
        process.exit(1);
      }`;
      const cli = start(t, "group", { script });
      await until(() => existsSync(cli.file("descendant")) && !!cli.read("descendant"));
      const descendant = Number(cli.read("descendant"));
      // Inherited pipes hold the first run open. With no pipes Algol is already in the retry.
      const count = stdio === "inherit" ? 1 : 2;
      await until(() => cli.read("runs").trim().split("\n").length === count);
      const pids = cli.read("runs").trim().split("\n").map(Number);
      await until(() => gone(pids[0]));
      assert.equal(gone(descendant), false);
      stopped(await cli.stop(), Networks.TESTNET);
      await until(() => [descendant, ...pids].every(gone));
    },
  );
}
