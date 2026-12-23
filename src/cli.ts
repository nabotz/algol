#!/usr/bin/env node
import { redact } from "./run.js";
import { scan } from "./scan.js";
import { runTest } from "./test.js";

const args = process.argv.slice(2);
if (args[0] === "scan") {
  process.exitCode = await scan(args.slice(1)).catch((error: unknown) => {
    console.error(redact(error instanceof Error ? error.message : String(error)));
    return 2;
  });
} else {
  process.exitCode = await runTest(args, {
    trial({ fault, verdict, reason, paid, expected }, code, json) {
      if (verdict === "NOT_PAID") console.error(`${code === 0 ? "Warning" : "Error"}: ${reason}`);
      if (!json) console.log(`${fault}: ${verdict} (${paid}/${expected}) — ${reason}`);
    },
    json(network, trials, error) {
      console.log(JSON.stringify({ version: 1, network, trials, error }));
    },
    error(message) {
      console.error(message);
    },
  });
}
