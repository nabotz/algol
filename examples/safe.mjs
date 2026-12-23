import { pay, sendAndPoll } from "./payment.mjs";

function submit(tx, save) {
  save();
  return sendAndPoll(tx, 60);
}

try {
  process.exitCode = (await pay(submit)) ? 0 : 1;
} catch {
  console.error("Could not confirm the payment; retry with the saved transaction.");
  process.exitCode = 1;
}
