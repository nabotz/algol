import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Refuse the SDK at module resolution, instead of guessing from startup time.
const moduleURL = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const guard = moduleURL(`export function resolve(name, context, next) {
  if (name.startsWith("@stellar/stellar-sdk")) throw new Error("Unexpected SDK load");
  return next(name, context);
}`);
const preload = moduleURL(`import { register } from "node:module"; register("${guard}");`);

for (const [args, expected] of [
  [["--help"], /algol test[\s\S]*algol scan/],
  [["test", "--fault", "none", "-h"], /--timeout.*120/],
  [["scan", "--help"], /--limit.*1000/],
  [["--version"], JSON.parse(readFileSync("package.json", "utf8")).version],
]) {
  test(`${args.join(" ")} works without loading the SDK`, () => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", preload, "dist/cli.js", ...args],
      { encoding: "utf8" },
    );
    assert.equal(status, 0, stderr);
    assert.equal(stderr, "");
    if (typeof expected === "string") assert.equal(stdout.trim(), expected);
    else assert.match(stdout, expected);
    for (const line of stdout.split("\n")) assert.ok(line.length <= 100, line);
  });
}
