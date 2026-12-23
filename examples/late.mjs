// Saving only when the send fails is too late: a crash skips the error handler.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import { build, sendAndPoll, server } from "./payment.mjs";

async function pay() {
  const file = join(process.env.STATE_DIR, "payment.json");
  const rpcUrl = process.env.STELLAR_RPC_URL;
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const result = await server.getTransaction(saved.hash);
    if (result.status !== "NOT_FOUND") return result.status === "SUCCESS";

    const tx = TransactionBuilder.fromXdr(saved.envelope, process.env.STELLAR_NETWORK_PASSPHRASE);
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    const expired = maxTime > 0 && Number(result.latestLedgerCloseTime) > maxTime;
    if (!expired) return sendAndPoll(tx, 60);

    const covered =
      saved.rpcUrl === rpcUrl &&
      result.oldestLedger <= saved.ledger &&
      result.latestLedger >= saved.ledger;
    if (!covered) return false;
  }

  const tx = await build();
  const { latestLedger: ledger } = await server.getHealth();
  const hash = Buffer.from(tx.hash()).toString("hex");
  const paid = await sendAndPoll(tx, 60).catch(() => false);
  if (!paid) {
    writeFileSync(file, JSON.stringify({ rpcUrl, ledger, hash, envelope: tx.toXdr() }), {
      mode: 0o600,
    });
    console.error("Could not confirm the payment; retry with the saved transaction.");
  }
  return paid;
}

try {
  process.exitCode = (await pay()) ? 0 : 1;
} catch {
  console.error("Could not confirm the payment.");
  process.exitCode = 1;
}
