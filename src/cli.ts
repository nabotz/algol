#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { redact } from "./errors.js";
import { field } from "./json.js";
import { commandHelp, generalHelp, wantsHelp } from "./options.js";

async function main(argv: string[]) {
  if (!argv.length) {
    console.error(generalHelp);
    return 2;
  }
  const [command, ...args] = argv;
  if (command === "--version") {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    console.log(field(JSON.parse(manifest), "version"));
    return 0;
  }
  if (command === "--help" || command === "-h") {
    console.log(generalHelp);
    return 0;
  }
  if (command !== "scan" && command !== "test") {
    const kind = command.startsWith("-") ? "option" : "command";
    console.error(`Unknown ${kind} ${redact(JSON.stringify(command))}. Run algol --help.`);
    return 2;
  }
  if (wantsHelp(args)) {
    console.log(commandHelp(command));
    return 0;
  }
  // Only real commands need the Stellar SDK.
  if (command === "scan") {
    const { scan } = await import("./scan.js");
    return scan(args).catch((error: unknown) => {
      console.error(redact(error instanceof Error ? error.message : String(error)));
      return 2;
    });
  }
  const { runTest } = await import("./test.js");
  return runTest(args, {
    trial({ fault, verdict, reason, paid, expected }, code, json) {
      if (verdict === "NOT_PAID") console.error(`${code === 0 ? "Warning" : "Error"}: ${reason}`);
      if (!json) console.log(`${fault}: ${verdict} (${paid}/${expected}) — ${reason}`);
    },
    json(line) {
      console.log(line);
    },
    error(message) {
      console.error(message);
    },
  });
}

process.exitCode = await main(process.argv.slice(2));
