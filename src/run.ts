import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { Run } from "./verdict.js";

export function redact(line: string) {
  return line.replace(/S[A-Z2-7]{55}/g, "[redacted]");
}

function stopTree(pid: number) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

export async function run([command, ...args]: string[], env: NodeJS.ProcessEnv, timeout: number): Promise<Run> {
  const child = spawn(command, args, {
    env,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Redact whole lines, even when a key spans two output chunks.
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on("line", (line) => console.error(redact(line)));
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (child.pid) stopTree(child.pid);
  }, timeout);
  child.once("exit", (_, signal) => {
    if (signal && child.pid && !timedOut) stopTree(child.pid);
  });
  try {
    const [code, signal] = await once(child, "close");
    return { exitCode: timedOut || signal ? null : code, timedOut };
  } catch {
    return { exitCode: null, timedOut };
  } finally {
    clearTimeout(timer);
  }
}
