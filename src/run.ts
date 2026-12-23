import { spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { spawn } from "cross-spawn";
import { redact } from "./errors.js";
import type { TrialControl } from "./proxy.js";
import { withTimeout } from "./stop.js";
import type { Run } from "./verdict.js";

function group(pid: number, signal: "SIGKILL" | 0) {
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

function exited(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null;
}

function stopTree(child: ChildProcess) {
  const { pid } = child;
  if (!pid) return false;
  if (process.platform !== "win32") return group(pid, "SIGKILL");
  if (exited(child)) return false;
  const { error } = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
    timeout: 2_000,
  });
  if (error) {
    child.kill("SIGKILL");
    console.error("Could not stop the command's process tree:", redact(error.message));
  }
  // A wrapper can exit as its children die, leaving taskkill with a nonzero status.
  // The command's exit, not taskkill's, tells us whether it stopped.
  return true;
}

function watchTree(child: ChildProcess, signal: AbortSignal) {
  function kill() {
    try {
      stopTree(child);
    } catch (error) {
      console.error("Could not stop the command's process tree:", redact(String(error)));
    }
  }
  signal.addEventListener("abort", kill, { once: true });
  return () => {
    // Even after exit and EOF a Unix group can have children without inherited output.
    if (!signal.aborted && (!child.pid || process.platform === "win32" || !group(child.pid, 0)))
      signal.removeEventListener("abort", kill);
  };
}

async function waitForExit(child: ChildProcess) {
  if (!child.pid || exited(child)) return;
  try {
    await once(child, "exit", { signal: AbortSignal.timeout(1_000) });
  } catch {
    console.error("Could not confirm that the command stopped.");
  }
}

export async function run(
  [command, ...args]: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
  { startRun, signal }: Pick<TrialControl, "startRun" | "signal">,
): Promise<Run> {
  // Both the initial command and every retry pass this gate, immediately before spawn.
  signal.throwIfAborted();
  let child;
  try {
    child = spawn(command, args, {
      env,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    startRun();
    return { exitCode: null, timedOut: false };
  }
  // Redact whole lines, even when a key spans two output chunks.
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on("line", (line) => {
      console.error(redact(line));
    });
  }
  const unwatch = watchTree(child, signal);
  const deadline = withTimeout(signal, timeout);
  let stopping = false;
  startRun(() => {
    if (exited(child) || deadline.aborted) return false;
    stopping = stopTree(child);
    return stopping;
  });
  try {
    const result = await commandResult(child, deadline, () => stopping);
    signal.throwIfAborted();
    return result;
  } catch {
    if (signal.aborted) {
      // The abort listener has already killed the tree. Don't let the proxy cut a held reply
      // until the command has exited, even if a descendant keeps its output open.
      await waitForExit(child);
      signal.throwIfAborted();
    }
    if (!deadline.aborted) return { exitCode: null, timedOut: false };
    stopTree(child);
    return { exitCode: null, timedOut: true };
  } finally {
    unwatch();
    // A detached descendant may keep the pipes open after the command exits.
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  }
}

async function commandResult(
  child: ChildProcess,
  signal: AbortSignal,
  stopping: () => boolean,
): Promise<Run> {
  // Subscribe to both up front: close can follow exit in the same tick.
  const closed = once(child, "close", { signal });
  const outcome: unknown[] = await Promise.race([once(child, "exit", { signal }), closed]);
  const [code, killed] = outcome;
  if (stopping()) {
    // Windows and wrappers can report a nonzero exit instead of a signal.
    return code === 0
      ? { exitCode: 0, timedOut: false }
      : { exitCode: null, timedOut: false, killed: true };
  }
  if (killed) stopTree(child);
  await closed;
  return { exitCode: killed || typeof code !== "number" ? null : code, timedOut: false };
}

export async function runApp(
  proxy: TrialControl,
  command: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
) {
  async function attempt() {
    const result = await run(command, env, timeout, proxy);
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
