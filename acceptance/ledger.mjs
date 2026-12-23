// Independent payment count from Horizon, which Algol itself does not use.
import { setTimeout as sleep } from "node:timers/promises";

const HORIZON = "https://horizon-testnet.stellar.org";

async function read(path, deadline) {
  for (;;) {
    const response = await fetch(HORIZON + path).catch(() => undefined);
    if (response?.ok) return response.json();
    if (Date.now() > deadline)
      throw new Error(`Horizon did not answer ${path}: ${response?.status ?? "no reply"}`);
    await sleep(2000);
  }
}

/** Every transfer from payer to recipient, one entry per operation, once Horizon has reached `ledger`. */
export async function transfersOnLedger({ payer, recipient, finalLedger }) {
  const deadline = Date.now() + 90_000;
  if (!Number.isInteger(finalLedger)) throw new Error("finalLedger is missing from the report");
  while ((await read("/", deadline)).history_latest_ledger < finalLedger) {
    if (Date.now() > deadline) throw new Error(`Horizon did not reach ledger ${finalLedger}`);
    await sleep(2000);
  }
  const page = await read(`/accounts/${recipient}/payments?limit=200&order=asc`, deadline);
  return page._embedded.records
    .filter(
      (r) =>
        r.type === "payment" && r.from === payer && r.to === recipient && r.transaction_successful,
    )
    .map((r) => ({
      hash: r.transaction_hash,
      asset: r.asset_type === "native" ? "XLM" : `${r.asset_code}:${r.asset_issuer}`,
      amount: r.amount,
    }));
}
