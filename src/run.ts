import { spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { spawn } from "cross-spawn";
import type { Run } from "./verdict.js";

export function redact(line: string) {
  return line.replace(/S[A-Z2-7]{55}/g, "[redacted]");
}

function stopTree(child: ChildProcess) {
  const { pid } = child;
  if (!pid) return;
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore", windowsHide: true, timeout: 1_000,
    });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

export async function run([command, ...args]: string[], env: NodeJS.ProcessEnv, timeout: number): Promise<Run> {
  let child;
  try {
    child = spawn(command, args, {
      env,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return { exitCode: null, timedOut: false };
  }
  // Redact whole lines, even when a key spans two output chunks.
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on("line", (line) => console.error(redact(line)));
  }
  const deadline = AbortSignal.timeout(timeout);
  child.once("exit", (_, signal) => {
    if (signal && !deadline.aborted) stopTree(child);
  });
  try {
    const [code, signal] = await once(child, "close", { signal: deadline });
    return { exitCode: signal ? null : code, timedOut: false };
  } catch {
    if (!deadline.aborted) return { exitCode: null, timedOut: false };
    stopTree(child);
    // A detached descendant may keep the pipes open after the command exits.
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
    return { exitCode: null, timedOut: true };
  }
}
