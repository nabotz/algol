import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { run } from "../dist/run.js";

test(
  "a timeout still returns a verdict when macOS reports EPERM for the killed group",
  { skip: process.platform === "win32" },
  async (t) => {
    const kill = process.kill.bind(process);
    t.mock.method(process, "kill", (pid, signal) => {
      if (pid < 0 && signal === 0) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      return kill(pid, signal);
    });
    const command = [process.execPath, "-e", "setTimeout(() => {}, 5000)"];
    assert.deepEqual(await run(command, process.env, 250), { exitCode: null, timedOut: true });
  },
);

test(
  "a Windows wrapper exiting during a stop request still counts as killed",
  { skip: process.platform !== "win32" },
  async () => {
    // Request the stop before Node observes the exit. It doesn't matter whether taskkill wins the race.
    const command = ["cmd.exe", "/d", "/c", "exit", "7"];
    const result = await run(command, process.env, 10_000, (stop) => stop());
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
    const result = await run([wrapper, "-e", check, "--", ...args], env, 5_000);
    assert.deepEqual(result, { exitCode: 7, timedOut: false });
  },
);
