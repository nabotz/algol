import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { run } from "../dist/run.js";

test("a Windows .cmd wrapper forwards literal arguments", { skip: process.platform !== "win32" }, async (t) => {
  const dir = mkdtempSync(resolve("algol-cmd-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wrapper = join(dir, "run payment.cmd");
  writeFileSync(wrapper, "@node %*\r\n");
  const args = ["", 'two words & "quotes" %PATH% ^', "!literal!", "trailing\\", "--flag"];
  const check = "process.exit(JSON.stringify(process.argv.slice(1)) === process.env.EXPECTED_ARGS ? 7 : 8)";
  const env = { ...process.env, EXPECTED_ARGS: JSON.stringify(args) };
  const result = await run([wrapper, "-e", check, "--", ...args], env, 5_000);
  assert.deepEqual(result, { exitCode: 7, timedOut: false });
});
