import { build, sendAndPoll } from "./payment.mjs";

try {
  process.exitCode = (await sendAndPoll(await build(), 10)) ? 0 : 1;
} catch {
  console.error("Could not confirm the payment.");
  process.exitCode = 1;
}
