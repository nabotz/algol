import { spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { spawn } from "cross-spawn";
import type { TrialControl } from "./proxy.js";
import type { Run } from "./verdict.js";

export function redact(line: string) {
  return line.replace(/S[A-Z2-7]{55}/g, "[redacted]");
}

function stopTree(child: ChildProcess) {
  const { pid } = child;
  if (!pid) return false;
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return false;
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 5_000,
    });
    // A wrapper can exit as its children die, leaving taskkill with a nonzero status.
    // The command's exit, not taskkill's, tells us whether it stopped.
    return true;
  }
  try {
    return process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
    return false;
  }
}

export async function run(
  [command, ...args]: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
  start?: TrialControl["startRun"],
): Promise<Run> {
  let child;
  try {
    child = spawn(command, args, {
      env,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    start?.();
    return { exitCode: null, timedOut: false };
  }
  // Redact whole lines, even when a key spans two output chunks.
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on("line", (line) => {
      console.error(redact(line));
    });
  }
  const deadline = AbortSignal.timeout(timeout);
  const state = { stopping: false };
  start?.(() => {
    // The command may already have exited while its output is still open.
    if (child.exitCode !== null || child.signalCode !== null || deadline.aborted) return false;
    state.stopping = stopTree(child);
    return state.stopping;
  });

  const detach = () => {
    // A detached descendant may keep the pipes open after the command exits.
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  };

  try {
    // Subscribe to both up front: close can follow exit in the same tick.
    const closed = once(child, "close", { signal: deadline });
    const outcome: unknown[] = await Promise.race([
      once(child, "exit", { signal: deadline }),
      closed,
    ]);
    const [code, signal] = outcome;
    if (state.stopping) {
      detach();
      // Windows and wrappers can report a nonzero exit instead of a signal.
      return code === 0
        ? { exitCode: 0, timedOut: false }
        : { exitCode: null, timedOut: false, killed: true };
    }
    if (signal) stopTree(child);
    await closed;
    return { exitCode: signal || typeof code !== "number" ? null : code, timedOut: false };
  } catch {
    if (!deadline.aborted) return { exitCode: null, timedOut: false };
    stopTree(child);
    detach();
    return { exitCode: null, timedOut: true };
  }
}

export async function runApp(
  proxy: TrialControl,
  command: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
) {
  async function attempt() {
    const result = await run(command, env, timeout, proxy.startRun);
    proxy.endRun(result);
    return result;
  }
  try {
    const first = await attempt();
    await proxy.disarm();
    if (first.killed || (first.exitCode !== null && first.exitCode !== 0))
      return [first, await attempt()];
    return [first];
  } finally {
    await proxy.close();
  }
}
