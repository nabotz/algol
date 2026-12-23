import { writeFileSync } from "node:fs";
import type { TestOptions } from "./options.js";
import type { SaveReport } from "./report.js";
import type { Trial } from "./trial.js";

const codes = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
const signals = Object.keys(codes);

// Signals reach the whole process, so the runner and trial share what the handler must clean up.
export const active: { trees: Set<() => void>; removeFolder?: () => void } = { trees: new Set() };

function write(fd: number, line: string) {
  try {
    writeFileSync(fd, line + "\n");
  } catch {
    // Ctrl+C may already have ended the reader at the other end of the pipe.
  }
}

function attempt(action: string, clean: () => void) {
  try {
    clean();
  } catch {
    write(2, `Could not ${action}.`);
  }
}

export function watchTest(
  options: TestOptions,
  trials: Trial[],
  report: SaveReport | undefined,
  json: (error: string) => string,
) {
  function stop(name: keyof typeof codes) {
    // Leave the final verdict alone while it is being printed and saved.
    if (trials.length === options.selected.length) return;
    const error = `Test stopped (${name}).`;
    // Never yield to the proxy or a retry. Kill the app before exit closes its connections.
    for (const kill of active.trees) attempt("stop the command tree", kill);
    if (active.removeFolder) attempt("remove the trial folder", active.removeFolder);
    if (report) {
      attempt("write the test report", () => {
        report(trials, error);
      });
    }
    write(2, error);
    if (options.json) write(1, json(error));
    process.exit(codes[name]);
  }

  for (const name of signals) process.on(name, stop);
  return () => {
    for (const name of signals) process.off(name, stop);
  };
}
