import { spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { spawn } from "cross-spawn";
import { redact } from "./errors.js";
import type { TrialControl } from "./proxy.js";
import { active } from "./stop.js";
import type { Run } from "./verdict.js";

function group(pid: number, signal: "SIGKILL" | 0) {
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    // macOS reports EPERM instead of ESRCH when only zombies remain in the group.
    if (error.code === "ESRCH" || error.code === "EPERM") return false;
    throw error;
  }
}

function stopTree(child: ChildProcess) {
  const { pid } = child;
  if (!pid) return false;
  if (process.platform !== "win32") return group(pid, "SIGKILL");
  if (child.exitCode !== null || child.signalCode !== null) return false;
  const { status } = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
    timeout: 2_000,
  });
  // A wrapper can exit as its children die, leaving taskkill with a nonzero status.
  if (status !== 0 && child.kill("SIGKILL")) {
    console.error("Could not stop the whole command tree.");
  }
  return true;
}

function watchTree(child: ChildProcess) {
  const kill = () => stopTree(child);
  active.trees.add(kill);
  return {
    kill,
    [Symbol.dispose]() {
      // A Unix group can outlive its leader and its pipes, even into the retry.
      if (!child.pid || process.platform === "win32" || !group(child.pid, 0))
        active.trees.delete(kill);
    },
  };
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
  using tree = watchTree(child);
  const deadline = AbortSignal.timeout(timeout);
  const state = { stopping: false };
  start?.(() => {
    // The command may already have exited while its output is still open.
    if (child.exitCode !== null || child.signalCode !== null || deadline.aborted) return false;
    state.stopping = tree.kill();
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
    if (signal) tree.kill();
    await closed;
    return { exitCode: signal || typeof code !== "number" ? null : code, timedOut: false };
  } catch {
    if (!deadline.aborted) return { exitCode: null, timedOut: false };
    tree.kill();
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
