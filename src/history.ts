import { setTimeout as sleep } from "node:timers/promises";
import type { Horizon } from "@stellar/stellar-sdk";
import type { Payment } from "./repeats.js";

async function get(url: URL) {
  for (let attempt = 0; ; attempt++) {
    let response: Response | undefined;
    try {
      response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (response.ok) return await response.json();
      await response.body?.cancel();
    } catch {
      // The connection can also break while reading a successful response.
      response = undefined;
    }
    if (attempt === 3 || (response && response.status !== 429 && response.status < 500)) {
      throw new Error(
        `Could not read Horizon history (${response ? `HTTP ${response.status}` : "no readable reply"}).`,
      );
    }
    const retry = response?.headers.get("retry-after");
    const delay = !retry
      ? 250 * 2 ** attempt
      : /^\d+$/.test(retry)
        ? Number(retry) * 1_000
        : Date.parse(retry) - Date.now();
    await sleep(Math.min(10_000, Math.max(0, delay)));
  }
}

type JoinedPayment = Horizon.HorizonApi.PaymentOperationResponse & {
  transaction: Horizon.HorizonApi.TransactionResponse;
};

function payout(op: JoinedPayment): Payment {
  const { memo_type, memo } = op.transaction;
  const native = op.asset_type === "native";
  if (
    !op.to ||
    !/^\d+\.\d{7}$/.test(op.amount) ||
    !Number.isFinite(Date.parse(op.created_at)) ||
    (!native && (!op.asset_code || !op.asset_issuer)) ||
    !memo_type ||
    (memo_type !== "none" && typeof memo !== "string")
  ) {
    throw new Error("Horizon returned an incomplete payment.");
  }
  return {
    hash: op.transaction_hash,
    at: op.created_at,
    recipient: op.to_muxed ?? op.to,
    asset: native ? "XLM" : `${op.asset_code}:${op.asset_issuer}`,
    amount: op.amount,
    memo: memo_type === "none" ? null : `${memo_type}:${memo}`,
  };
}

export async function history(horizon: URL, address: string, limit: number) {
  if (!horizon.pathname.endsWith("/")) horizon.pathname += "/";
  const { network_passphrase: network } = await get(horizon);
  if (!network || typeof network !== "string")
    throw new Error("Horizon did not identify its network.");
  const account = new URL(`accounts/${address}`, horizon);
  const url = new URL(`${account}/payments?order=desc&join=transactions`);
  const payments: Payment[] = [];
  let remaining = limit;
  let oldestHash = "";
  for (;;) {
    // Look ahead one record to distinguish hitting the limit from exhausting the server's history.
    const size = Math.min(200, remaining + 1);
    url.searchParams.set("limit", String(size));
    const records: Horizon.HorizonApi.BaseOperationResponse[] = (await get(url))._embedded.records;
    if (!Array.isArray(records)) throw new Error("Horizon did not return payment records.");
    for (const record of records) {
      if (!remaining) {
        // Operations of a transaction are contiguous, even across a page boundary.
        while (payments.at(-1)?.hash === oldestHash) payments.pop();
        return { network, payments: payments.reverse(), reachedEnd: false };
      }
      if (
        !record.type ||
        !record.transaction_hash ||
        typeof record.transaction_successful !== "boolean"
      ) {
        throw new Error("Horizon returned an incomplete operation.");
      }
      remaining--;
      oldestHash = record.transaction_hash;
      if (record.type !== "payment" || !record.transaction_successful) continue;
      const op = record as JoinedPayment;
      if (op.from === address) payments.push(payout(op));
    }
    if (records.length < size) break;
    const cursor = records.at(-1)!.paging_token;
    if (!cursor || cursor === url.searchParams.get("cursor"))
      throw new Error("Horizon did not advance the payment cursor.");
    url.searchParams.set("cursor", cursor);
  }
  // An empty collection alone doesn't distinguish an unknown account from one with no payments.
  if (remaining === limit && (await get(account)).account_id !== address)
    throw new Error("Unknown Horizon account.");
  return { network, payments: payments.reverse(), reachedEnd: true };
}
