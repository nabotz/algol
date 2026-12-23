import { setTimeout as sleep } from "node:timers/promises";
import { field, isObject, member } from "./json.js";
import type { Payment } from "./repeats.js";

export async function history(horizon: URL, address: string, limit: number) {
  if (!horizon.pathname.endsWith("/")) horizon.pathname += "/";
  const network = networkName(await get(horizon));
  const account = new URL(`accounts/${address}`, horizon);
  const url = new URL(`${account.href}/payments?order=desc&join=transactions`);
  const payments: Payment[] = [];
  let remaining = limit;
  let oldestHash = "";
  for (;;) {
    // Look ahead one record to distinguish hitting the limit from exhausting the server's history.
    const size = Math.min(200, remaining + 1);
    url.searchParams.set("limit", String(size));
    const records = paymentRecords(await get(url));
    const count = Math.min(remaining, records.length);
    for (let i = 0; i < count; i++) oldestHash = collectPayment(records[i], address, payments);
    remaining -= count;
    if (count < records.length) {
      // Operations of a transaction are contiguous, even across a page boundary.
      while (payments.at(-1)?.hash === oldestHash) payments.pop();
      return { network, payments: payments.reverse(), reachedEnd: false };
    }
    if (records.length < size) break;
    advanceCursor(url, records.at(-1));
  }
  // An empty collection alone doesn't distinguish an unknown account from one with no payments.
  if (remaining === limit && member(await get(account), "account_id") !== address)
    throw new Error("Unknown Horizon account.");
  return { network, payments: payments.reverse(), reachedEnd: true };
}

function networkName(root: unknown) {
  if (root === null)
    throw new TypeError(
      "Cannot destructure property 'network_passphrase' of '(intermediate value)' as it is null.",
    );
  const network = field(root, "network_passphrase");
  if (!network || typeof network !== "string")
    throw new Error("Horizon did not identify its network.");
  return network;
}

function paymentRecords(page: unknown): unknown[] {
  const records = member(member(page, "_embedded"), "records");
  if (!Array.isArray(records)) throw new Error("Horizon did not return payment records.");
  return records;
}

function advanceCursor(url: URL, last: unknown) {
  const cursor = field(last, "paging_token");
  if (typeof cursor !== "string" || !cursor || cursor === url.searchParams.get("cursor"))
    throw new Error("Horizon did not advance the payment cursor.");
  url.searchParams.set("cursor", cursor);
}

function collectPayment(record: unknown, address: string, payments: Payment[]) {
  const type = member(record, "type");
  if (
    !isObject(record) ||
    typeof type !== "string" ||
    !type ||
    typeof record.transaction_hash !== "string" ||
    !record.transaction_hash ||
    typeof record.transaction_successful !== "boolean"
  ) {
    throw new Error("Horizon returned an incomplete operation.");
  }
  const hash = record.transaction_hash;
  if (type === "payment" && record.transaction_successful && record.from === address)
    payments.push(payout(record, hash));
  return hash;
}

function paymentText(value: unknown) {
  if (typeof value !== "string" || !value)
    throw new Error("Horizon returned an incomplete payment.");
  return value;
}

function transactionMemo(transaction: unknown) {
  if (transaction === undefined || transaction === null)
    throw new TypeError(
      `Cannot destructure property 'memo_type' of 'op.transaction' as it is ${String(transaction)}.`,
    );
  const type = paymentText(field(transaction, "memo_type"));
  if (type === "none") return null;
  const memo = field(transaction, "memo");
  if (typeof memo !== "string") throw new Error("Horizon returned an incomplete payment.");
  return `${type}:${memo}`;
}

function payout(op: Record<string, unknown>, hash: string): Payment {
  const memo = transactionMemo(op.transaction);
  const to = paymentText(op.to);
  const amount = paymentText(op.amount);
  const at = paymentText(op.created_at);
  if (!/^\d+\.\d{7}$/.test(amount) || !Number.isFinite(Date.parse(at)))
    throw new Error("Horizon returned an incomplete payment.");
  const native = op.asset_type === "native";
  return {
    hash,
    at,
    recipient: paymentText(op.to_muxed ?? to),
    asset: native ? "XLM" : `${paymentText(op.asset_code)}:${paymentText(op.asset_issuer)}`,
    amount,
    memo,
  };
}

async function get(url: URL): Promise<unknown> {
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
    await sleep(retryDelay(response?.headers.get("retry-after"), attempt));
  }
}

function retryDelay(retry: string | null | undefined, attempt: number) {
  const delay = !retry
    ? 250 * 2 ** attempt
    : /^\d+$/.test(retry)
      ? Number(retry) * 1_000
      : Date.parse(retry) - Date.now();
  return Math.min(10_000, Math.max(0, delay));
}
