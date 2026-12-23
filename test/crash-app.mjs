import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [mode, ...envelopes] = process.argv.slice(2);
process.chdir(process.env.STATE_DIR);
if (existsSync("pid")) {
  writeFileSync("restart", existsSync("landed") ? "after" : "before");
  if (mode === "hang") await sleep(30_000);
  process.exit(0);
}
writeFileSync("pid", String(process.pid));

if (mode === "pipes") {
  // Keep the first command's output open until the restart, even if its process group dies.
  const wait = `const fs = require('node:fs');
    setInterval(() => { if (fs.existsSync('restart') || !fs.existsSync('pid')) process.exit(); }, 50);
    setTimeout(() => process.exit(), 15000);`;
  spawn(process.execPath, ["-e", wait], {
    detached: true,
    stdio: "inherit",
    windowsHide: true,
  }).unref();
}
if (mode.startsWith("exit-")) {
  setInterval(() => {
    if (existsSync("received")) process.exit(Number(mode.slice(5)));
  }, 10);
}

async function send(transaction) {
  const response = await fetch(process.env.STELLAR_RPC_URL, {
    method: "POST",
    body: JSON.stringify({ method: "sendTransaction", params: { transaction } }),
  });
  return (await response.json()).result.status;
}

if (mode === "refusal" && (await send(envelopes[0])) !== "TRY_AGAIN_LATER") process.exit(8);
try {
  await Promise.all(envelopes.map(send));
} finally {
  writeFileSync("reply", "The app got a reply or a connection error.");
}
