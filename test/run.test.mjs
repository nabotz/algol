import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { trialLog } from "../dist/events.js";
import { run, runApp } from "../dist/run.js";
import { trial } from "./fault-server.mjs";

test("a stop at the end of disarm cannot start a second payout", async (t) => {
  const dir = mkdtempSync(resolve("algol-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const controller = new AbortController();
  const { proxy } = await trial(t, "none", controller);
  const { disarm } = proxy;
  proxy.disarm = async () => {
    await disarm();
    controller.abort(new Error("stopped between runs"));
  };
  const pay = "require('node:fs').appendFileSync(process.argv[1], 'paid'); process.exit(1)";
  const file = join(dir, "payments");
  await assert.rejects(
    runApp(proxy, [process.execPath, "-e", pay, file], process.env, 5_000),
    /stopped between runs/,
  );
  assert.equal(readFileSync(file, "utf8"), "paid");
});

function gone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return true;
  }
}

for (const stdio of ["inherit", "ignore"]) {
  test(
    `stop a Unix group after its leader exits (child stdio: ${stdio})`,
    {
      skip: process.platform === "win32",
      timeout: 10_000,
    },
    async (t) => {
      const dir = mkdtempSync(resolve("algol-group-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const file = join(dir, "pids");
      const command = `const child = require("node:child_process").spawn(
      process.execPath, ["-e", "setTimeout(() => process.exit(), 15000)"], { stdio: "${stdio}" });
      child.unref();
      require("node:fs").writeFileSync(process.argv[1], JSON.stringify([process.pid, child.pid]));`;
      const controller = new AbortController();
      const { proxy } = await trial(t, "none", controller);
      const drain = Promise.withResolvers();
      const entered = Promise.withResolvers();
      proxy.disarm = () => {
        entered.resolve();
        return drain.promise;
      };
      const running = runApp(proxy, [process.execPath, "-e", command, file], process.env, 8_000);
      if (stdio === "ignore") await entered.promise;
      const deadline = Date.now() + 4_000;
      while (!existsSync(file) && Date.now() < deadline) await sleep(10);
      const [parent, child] = JSON.parse(readFileSync(file, "utf8"));
      while (!gone(parent) && Date.now() < deadline) await sleep(10);
      assert.ok(gone(parent), "the group leader did not exit");
      assert.equal(gone(child), false);
      controller.abort();
      drain.resolve();
      await running.catch((error) => assert.equal(error.name, "AbortError"));
      for (const end = Date.now() + 3_000; !gone(child) && Date.now() < end;) await sleep(20);
      assert.ok(gone(child), "a member of the command's process group survived");
    },
  );
}

test(
  "a Windows wrapper exiting during a stop request still counts as killed",
  { skip: process.platform !== "win32" },
  async () => {
    // Request the stop before Node observes the exit. It doesn't matter whether taskkill wins the race.
    const command = ["cmd.exe", "/d", "/c", "exit", "7"];
    const result = await run(command, process.env, 10_000, {
      signal: new AbortController().signal,
      startRun: (stop) => stop(),
    });
    assert.deepEqual(result, { exitCode: null, timedOut: false, killed: true });
  },
);

test(
  "a Windows .cmd wrapper forwards literal arguments",
  { skip: process.platform !== "win32" },
  async (t) => {
    const dir = mkdtempSync(resolve("algol-cmd-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const wrapper = join(dir, "run payment.cmd");
    writeFileSync(wrapper, "@node %*\r\n");
    const args = ["", 'two words & "quotes" %PATH% ^', "!literal!", "trailing\\", "--flag"];
    const check =
      "process.exit(JSON.stringify(process.argv.slice(1)) === process.env.EXPECTED_ARGS ? 7 : 8)";
    const env = { ...process.env, EXPECTED_ARGS: JSON.stringify(args) };
    const result = await run([wrapper, "-e", check, "--", ...args], env, 5_000, {
      signal: new AbortController().signal,
      startRun: trialLog().startRun,
    });
    assert.deepEqual(result, { exitCode: 7, timedOut: false });
  },
);
