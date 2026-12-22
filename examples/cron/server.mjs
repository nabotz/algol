import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { build, sendAndPoll } from "../payment.mjs";

export function cronServer(file) {
  return createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/cron") return res.writeHead(404).end();

    const queue = JSON.parse(readFileSync(file, "utf8"));
    const job = queue.shift();
    if (job) {
      let paid = false;
      try {
        const tx = await build(job.destination, job.amount);
        paid = await sendAndPoll(tx, 60);
      } catch {
        console.error("Could not confirm the payment.");
      }
      // Deliberately unsafe: the next tick builds a new transaction for this job.
      if (!paid) queue.push(job);
      writeFileSync(file, JSON.stringify(queue));
    }
    res.end(JSON.stringify({ paid: queue.length === 0 }));
  });
}
