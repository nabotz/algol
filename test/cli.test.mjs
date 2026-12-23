import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { algol } from "../acceptance/helpers.mjs";

// Refuse the SDK at module resolution, instead of guessing from startup time.
const moduleURL = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const guard = moduleURL(`export function resolve(name, context, next) {
  if (name.startsWith("@stellar/stellar-sdk")) throw new Error("Unexpected SDK load");
  return next(name, context);
}`);
const preload = moduleURL(`import { register } from "node:module"; register("${guard}");`);

for (const [args, expected] of [
  [
    ["--help"],
    /^Algol .*Stellar.*\n.*algol test \[OPTIONS\] -- COMMAND[\s\S]*algol scan ADDRESS[\s\S]*--version/,
  ],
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

test("a forgotten separator points to -- before the command, even with a final --json", async () => {
  const { code, stderr, stdout } = await algol(["test", "node", "pay.mjs", "--json"]);
  assert.equal(code, 2);
  assert.match(stderr, /-- before the command.*\n.*algol test --help/i);
  assert.doesNotMatch(stderr, /positional/i);
  assert.match(JSON.parse(stdout).error, /-- before the command/i);
});

for (const name of ["RPC", "Horizon"]) {
  test(`an unreachable ${name} names the option but keeps the address private`, async (t) => {
    const server = createServer((req, res) => {
      if (req.url.startsWith("/website")) return res.end("<html>private-route</html>");
      if (req.url.startsWith("/wrong-json")) return res.end('{"result":{}}');
      if (req.url.startsWith("/denied")) return res.writeHead(403).end();
      if (req.url !== "/") return req.socket.destroy();
      res.end(JSON.stringify({ result: { passphrase: "Test SDF Network ; September 2015" } }));
    }).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}`;
    const message = `Could not reach a Stellar ${name} server. Check --${name.toLowerCase()}.`;
    for (const path of ["unreachable", "website", "wrong-json", "denied"]) {
      const address = `${url}/${path}/private-route`;
      const rpc = name === "RPC" ? address : url;
      const { code, stdout, stderr } = await algol([
        "test",
        "--rpc",
        rpc,
        "--horizon",
        address,
        "--json",
        "--",
        "node",
        "-e",
        "0",
      ]);
      assert.equal(code, 2, path);
      assert.equal(stderr, `${message}\n`, path);
      assert.equal(JSON.parse(stdout).error, message, path);
      assert.doesNotMatch(stdout, /127\.0\.0\.1|private-route/);
    }
  });
}
