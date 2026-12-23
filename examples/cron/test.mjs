import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cronServer } from "./server.mjs";

const file = join(process.env.STATE_DIR, "queue.json");
const server = cronServer(file).listen(0, "127.0.0.1");
await once(server, "listening");
try {
  if (!existsSync(file)) {
    const job = {
      destination: process.env.STELLAR_DESTINATION,
      amount: process.env.STELLAR_AMOUNT,
    };
    writeFileSync(file, JSON.stringify([job]));
  }
  const response = await fetch(`http://127.0.0.1:${server.address().port}/cron`, {
    method: "POST",
  });
  process.exitCode = response.ok && (await response.json()).paid ? 0 : 1;
} finally {
  server.close();
}
