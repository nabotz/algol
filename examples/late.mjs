// Saving only when the send fails is too late: a crash skips the error handler.
import { pay, sendAndPoll } from "./payment.mjs";

async function submit(tx, save) {
  const paid = await sendAndPoll(tx, 60).catch(() => false);
  if (!paid) {
    save();
    console.error("Could not confirm the payment; retry with the saved transaction.");
  }
  return paid;
}

try {
  process.exitCode = (await pay(submit)) ? 0 : 1;
} catch {
  console.error("Could not confirm the payment.");
  process.exitCode = 1;
}
