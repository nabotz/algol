import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import { provesAbsence } from "../dist/ledger.js";
import { build, sendAndPoll, server } from "./payment.mjs";

async function pay() {
  const file = join(process.env.STATE_DIR, "payment.json");
  const rpcUrl = process.env.STELLAR_RPC_URL;
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const tx = TransactionBuilder.fromXdr(saved.envelope, process.env.STELLAR_NETWORK_PASSPHRASE);
    const result = await server.getTransaction(Buffer.from(tx.hash()).toString("hex"));
    if (result.status !== "NOT_FOUND") return result.status === "SUCCESS";
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    if (!maxTime || Number(result.latestLedgerCloseTime) <= maxTime) return sendAndPoll(tx, 60);
    if (saved.rpcUrl !== rpcUrl || !provesAbsence(result, saved.ledger, maxTime)) return false;
  }

  const tx = await build();
  const { latestLedger: ledger } = await server.getHealth();
  writeFileSync(file, JSON.stringify({ rpcUrl, ledger, envelope: tx.toXdr() }), { mode: 0o600 });
  return sendAndPoll(tx, 60);
}

try {
  process.exitCode = await pay() ? 0 : 1;
} catch {
  console.error("Could not confirm the payment; retry with the saved transaction.");
  process.exitCode = 1;
}
