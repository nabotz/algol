import { AlgolError } from "./errors.js";

const codes = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

/** One lifetime for the test, including setup, both attempts and the waits between them. */
export function watchTest() {
  const controller = new AbortController();
  let stopped: { code: number; error: AlgolError } | undefined;
  let finished = false;

  const handlers = Object.entries(codes).map(([name, code]) => {
    function stop() {
      if (stopped) process.exit(stopped.code);
      if (finished) return;
      stopped = { code, error: new AlgolError(`Test stopped (${name}).`) };
      // The runner kills the tree synchronously. It waits for exit before closing the proxy.
      controller.abort(stopped.error);
    }
    process.on(name, stop);
    return { name, stop };
  });

  return {
    signal: controller.signal,
    get reason() {
      return stopped?.error;
    },
    get exitCode() {
      return stopped?.code;
    },
    finish() {
      // Ignore late signals until the completed result has been printed and saved.
      finished = true;
    },
    [Symbol.dispose]() {
      for (const { name, stop } of handlers) process.off(name, stop);
    },
  };
}

export function withTimeout(signal: AbortSignal, ms: number) {
  signal.throwIfAborted();
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}
