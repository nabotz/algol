// Preload only in the CLI, not in the app. Use the real runner, HTTPS proxy and filesystem.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Networks, rpc } from "@stellar/stellar-sdk";

const { PAUSE, FAIL } = process.env;
function raise(name) {
  if (!process.emit(name, name)) process.exit(99);
}
if (process.platform === "win32") {
  process.on("message", raise);
  process.channel.unref();
}

function hold() {
  process.send("waiting");
  process.channel.ref();
  return new Promise(() => {});
}

globalThis.fetch = async (url, { body }) => {
  const method = body ? JSON.parse(body).method : new URL(url).hostname;
  switch (method) {
    case "getNetwork":
      if (PAUSE === "RPC") return hold();
      return Response.json({ result: { passphrase: Networks.TESTNET } });
    case "horizon-testnet.stellar.org":
      return Response.json({ network_passphrase: Networks.TESTNET });
    case "friendbot.stellar.org":
      fs.appendFileSync("funding", "account\n");
      if (PAUSE === "next" && completed) {
        // The first command is gone. Simulate another group taking its ID without signalling it.
        process.kill = (pid) => {
          fs.writeFileSync("killed", String(pid));
          return true;
        };
        return hold();
      }
      if (PAUSE === "Friendbot") return hold();
      return new Response();
    case "sendTransaction":
      fs.appendFileSync("payments", "sent\n");
      if (PAUSE === "submission") return hold();
      return Response.json({ result: { status: "PENDING" } });
    default:
      throw new Error(`Unexpected request: ${method}`);
  }
};

let completed = 0;
rpc.Server.prototype.getLedgerEntries = async (...keys) => {
  if (keys.length === 1 && ++completed === 2 && PAUSE === "ledger") return hold();
  const entries = keys.map((key) => ({ key, val: { type: "account", value: { seqNum: 1n } } }));
  return { latestLedger: 42, entries };
};
rpc.Server.prototype.getTransaction = hold;

// Only an in-process signal can hit the exact instant of a synchronous print or save.
if (PAUSE === "printing" || PAUSE === "saving") {
  const log = console.log;
  console.log = (...args) => {
    if (PAUSE === "printing") raise("SIGINT");
    log(...args);
  };
  const write = fs.writeFileSync;
  fs.writeFileSync = (file, data, ...rest) => {
    if (PAUSE === "saving" && file === "result.html" && data.includes("<section")) raise("SIGHUP");
    return write(file, data, ...rest);
  };
  process.once("beforeExit", () => {
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      if (process.emit(name, name)) process.exitCode = 99;
    }
  });
}

if (FAIL === "folder") {
  fs.rmSync = () => {
    throw new Error("Removal denied");
  };
}
if (FAIL === "taskkill") {
  const { spawnSync } = childProcess;
  childProcess.spawnSync = (cmd, ...args) =>
    cmd === "taskkill" ? { status: 1 } : spawnSync(cmd, ...args);
}
if (FAIL === "tree") {
  // Deliver the kill for real, then simulate an OS error so no test app is left behind.
  const windows = process.platform === "win32";
  const target = windows ? childProcess : process;
  const method = windows ? "spawnSync" : "kill";
  const original = target[method];
  target[method] = function (...args) {
    const result = original.apply(this, args);
    if (windows ? args[0] === "taskkill" : args[1] === "SIGKILL") throw new Error("Kill failed");
    return result;
  };
}
syncBuiltinESMExports();
