import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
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
import fs from "node:fs/promises";
import { Server } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { Networks, rpc } from "@stellar/stellar-sdk";
import { runTest } from "../dist/test.js";
import { a } from "./fault-server.mjs";

const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
const handlers = () => signals.map((name) => process.listeners(name));
const read = (file) => readFileSync(file, "utf8");
const app = `require("node:fs").appendFileSync("runs", process.pid + "\\n");`;
const submit = `${app}
  fetch(process.env.STELLAR_RPC_URL, {
    method: "POST",
    body: JSON.stringify({ method: "sendTransaction", params: { transaction: "${a.envelope}" } })
  }).finally(() => require("node:fs").writeFileSync("reply", "received"));`;

// Use the real SDK network check, runner, proxy and files. Only the upstream replies are local.
function localTest(t, { hold, name = "SIGINT", asset = "XLM" } = {}) {
  const cwd = process.cwd();
  const dir = mkdtempSync(resolve("algol-stop-"));
  process.chdir(dir);
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(".algol");
  writeFileSync(".algol/keep", "another test");
  const requests = [];
  let stoppedAt;
  function stop() {
    stoppedAt = Date.now();
    process.emit(name, name);
  }
  t.mock.method(globalThis, "fetch", async (input, { body, signal }) => {
    const method = body ? JSON.parse(body).method : new URL(input).hostname;
    requests.push(method);
    if (method === hold) {
      if (requests.indexOf(method) === requests.length - 1) setImmediate(stop);
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    }
    if (method === "getNetwork") return Response.json({ result: { passphrase: Networks.TESTNET } });
    if (method === "horizon-testnet.stellar.org")
      return Response.json({ network_passphrase: Networks.TESTNET });
    if (method === "friendbot.stellar.org") return new Response();
    if (method === "sendTransaction") return Response.json({ result: { status: "PENDING" } });
    throw new Error(`Unexpected request: ${method}`);
  });
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async (...keys) => {
    if (hold === "final snapshot" && keys.length === 1) {
      setImmediate(stop);
      return Promise.withResolvers().promise;
    }
    const entries = keys.map((key) => ({ key, val: { type: "account", value: { seqNum: 1n } } }));
    return { latestLedger: 42, entries };
  });
  const errors = [];
  const results = [];
  const output = {
    error: (message) => errors.push(message),
    trial: t.mock.fn(),
    json: (network, trials, error) => results.push({ network, trials, error }),
  };
  async function run(faults = ["none"], script = app) {
    const before = handlers();
    const code = await runTest(
      [
        ...faults.flatMap((fault) => ["--fault", fault]),
        "--asset",
        asset,
        "--json",
        "--report",
        "result.html",
        "--",
        process.execPath,
        "-e",
        script,
      ],
      output,
    );
    assert.deepEqual(handlers(), before, "a test left signal handlers installed");
    if (stoppedAt) assert.ok(Date.now() - stoppedAt < 5_000, "slow stop");
    assert.equal(results.length, 1);
    return { code, ...results[0], errors: errors.join("\n"), requests };
  }
  return { run, stop, output };
}

function assertStopped(result, code = 130) {
  assert.equal(result.code, code, result.errors);
  assert.match(result.error, /stopped/i);
  assert.match(result.errors, /stopped/i);
  assert.deepEqual(result.trials, []);
  assert.deepEqual(readdirSync(".algol"), ["keep"]);
  assert.equal(read(".algol/keep"), "another test");
  const report = read("result.html");
  assert.match(report, /stopped/i);
  assert.doesNotMatch(report, /<section/);
}

for (const [hold, name, code, asset] of [
  ["getNetwork", "SIGINT", 130],
  ["horizon-testnet.stellar.org", "SIGTERM", 143],
  ["friendbot.stellar.org", "SIGHUP", 129],
  ["sendTransaction", "SIGINT", 130, "USDC"],
]) {
  test(`${name} interrupts ${hold} without starting the app`, { timeout: 5_000 }, async (t) => {
    const { run } = localTest(t, { hold, name, asset });
    const result = await run();
    assertStopped(result, code);
    assert.equal(result.requests.at(-1), hold);
    assert.equal(existsSync("runs"), false);
  });
}

for (const fail of [false, true]) {
  test(`stop during mkdtemp: ${fail ? "report a failed removal" : "remove the new folder"}`, async (t) => {
    const { run, stop } = localTest(t);
    const { mkdtemp } = fs;
    t.mock.method(fs, "mkdtemp", (prefix) => {
      const pending = mkdtemp(prefix);
      stop();
      return pending;
    });
    if (fail)
      t.mock.method(fs, "rm", async () => {
        throw new Error("Removal denied");
      });
    syncBuiltinESMExports();
    const result = await run();
    assert.equal(existsSync("runs"), false);
    if (!fail) return assertStopped(result);
    assert.equal(result.code, 130);
    assert.match(result.error, /stopped/i);
    assert.match(result.errors, /Removal denied/);
    assert.match(read("result.html"), /stopped/i);
  });
}

test("a report write failure cannot replace the exit code of a stop", async (t) => {
  const { run } = localTest(t, { hold: "getNetwork", name: "SIGTERM" });
  const { writeFile } = fs;
  t.mock.method(fs, "writeFile", async (path, data) => {
    if (data.includes("stopped")) throw new Error("No space");
    await writeFile(path, data);
  });
  syncBuiltinESMExports();
  const result = await run();
  assert.equal(result.code, 143);
  assert.match(result.error, /stopped/i);
  assert.match(result.errors, /could not write the test report/i);
});

for (const [fault, hold] of [
  ["none", "sendTransaction"],
  ["crash", "getTransaction"],
  ["drop-send", "getTransaction"],
]) {
  test(
    `stop while ${fault} holds a reply: kill before disconnect, never restart`,
    { timeout: 8_000 },
    async (t) => {
      const { run } = localTest(t, { hold });
      const { closeAllConnections } = Server.prototype;
      const aliveAtClose = [];
      t.mock.method(Server.prototype, "closeAllConnections", function () {
        const pid = Number(read("runs").split("\n")[0]);
        try {
          process.kill(pid, 0);
          aliveAtClose.push(pid);
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
        closeAllConnections.call(this);
      });
      const result = await run([fault, "none"], submit);
      assertStopped(result);
      assert.deepEqual(aliveAtClose, []);
      assert.equal(existsSync("reply"), false, "the app saw a reply or socket error");
      assert.match(read("runs"), /^\d+\n$/);
      assert.equal(result.requests.filter((method) => method === "sendTransaction").length, 1);
      assert.equal(result.requests.at(-1), hold);
    },
  );
}

test("stop during the final ledger read discards the current trial and skips the next", async (t) => {
  const { run } = localTest(t, { hold: "final snapshot" });
  assertStopped(await run(["none", "crash"]));
  assert.match(read("runs"), /^\d+\n$/);
});

test("a stop between trials saves only the finished result and never funds the next", async (t) => {
  const { run, stop, output } = localTest(t);
  output.trial = stop;
  const result = await run(["none", "crash"]);
  assert.equal(result.code, 130);
  assert.match(result.error, /stopped/i);
  assert.deepEqual(
    result.trials.map((trial) => trial.fault),
    ["none"],
  );
  assert.equal(result.requests.filter((request) => request === "friendbot.stellar.org").length, 2);
  const report = read("result.html");
  assert.match(report, /stopped/i);
  assert.deepEqual(
    [...report.matchAll(/data-fault="(.*?)"/g)].map((m) => m[1]),
    ["none"],
  );
});

test("a signal while printing the last verdict or saving it cannot change it", async (t) => {
  const { run, stop, output } = localTest(t);
  output.trial = stop;
  const { writeFile } = fs;
  t.mock.method(fs, "writeFile", async (path, data, options) => {
    if (path === "result.html" && data.includes("<section")) stop();
    await writeFile(path, data, options);
  });
  syncBuiltinESMExports();
  const result = await run();
  assert.equal(result.code, 1, result.errors);
  assert.equal(result.error, undefined);
  assert.deepEqual(
    result.trials.map((trial) => trial.verdict),
    ["FALSE_SUCCESS"],
  );
  assert.doesNotMatch(read("result.html"), /Incomplete test|stopped/i);
});

test("a stop does not wait for a stalled TLS handshake", { timeout: 20_000 }, async (t) => {
  const server = createServer().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = `https://127.0.0.1:${server.address().port}`;
  const raise = `process.once("message", () => process.emit("SIGTERM", "SIGTERM"))`;
  const windows = process.platform === "win32";
  const child = fork("dist/cli.js", ["test", "--rpc", url, "--json", "--", "node", "-e", "0"], {
    silent: true,
    execArgv: windows ? ["--import", `data:text/javascript,${encodeURIComponent(raise)}`] : [],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  const stdout = text(child.stdout);
  const stderr = text(child.stderr);
  const closed = once(child, "close");
  const [socket] = await once(server, "connection");
  t.after(() => socket.destroy());
  socket.on("error", (error) => assert.equal(error.code, "ECONNRESET"));
  // Don't answer the client's TLS hello.
  const start = Date.now();
  if (windows) child.send("stop");
  else child.kill("SIGTERM");
  assert.deepEqual(await closed, [143, null], await stderr);
  assert.ok(Date.now() - start < 5_000);
  const result = JSON.parse(await stdout);
  assert.deepEqual(result.trials, []);
  assert.match(result.error, /stopped/i);
});

test("a second signal exits immediately even if cleanup cannot finish", () => {
  const code = `import { watchTest } from './dist/stop.js';
    watchTest();
    process.emit('SIGINT', 'SIGINT');
    process.emit('SIGINT', 'SIGINT');
    process.exit(99);`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    timeout: 3_000,
  });
  assert.equal(result.status, 130, String(result.stderr));
});
