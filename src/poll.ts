import { setTimeout as sleep } from "node:timers/promises";

// Only retry the read. The caller decides what each real answer means.
export async function* poll<T>(deadline: number, read: () => Promise<T>) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return;
  const timer = new AbortController();
  const limit = sleep(remaining, undefined, { signal: timer.signal });
  try {
    do {
      const reply = await Promise.race([read().catch(() => undefined), limit]);
      if (reply !== undefined) yield reply;
      const delay = Math.min(1_000, deadline - Date.now());
      if (delay > 0) await sleep(delay);
    } while (Date.now() < deadline);
  } finally {
    timer.abort();
  }
}
