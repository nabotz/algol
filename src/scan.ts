import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { StrKey, type Horizon } from "@stellar/stellar-sdk";

type Receipt = { hash: string; at: string };
type Payout = { recipient: string; asset: string; amount: string; memo: string | null };
type Payment = Payout & Receipt;
type Finding = Payout & {
  level: "LIKELY" | "POSSIBLE";
  extra: string;
  gapSeconds: number;
  payments: Receipt[];
};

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

async function history(horizon: URL, address: string, limit: number) {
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

function groupBy<K>(payments: Payment[], key: (payment: Payment) => K) {
  const groups = new Map<K, Payment[]>();
  for (const payment of payments) {
    const id = key(payment);
    const group = groups.get(id);
    if (group) group.push(payment);
    else groups.set(id, [payment]);
  }
  return groups;
}

function paymentKey({ recipient, asset, amount, memo }: Payment) {
  return JSON.stringify([recipient, asset, amount, memo]);
}

function references(payments: Payment[]) {
  const result = new Set<string>();
  let total = 0;
  let unique = 0;
  for (const [memo, matches] of groupBy(payments, (p) => p.memo)) {
    if (memo === null) continue;
    const transactions = groupBy(matches, (p) => p.hash);
    total += transactions.size;
    if (transactions.size === 1) unique++;
    else if (transactions.size <= 3) {
      // Compare batches independent of order, retaining repeated operations.
      const batches = new Set<string>();
      for (const batch of transactions.values())
        batches.add(JSON.stringify(batch.map(paymentKey).sort()));
      if (batches.size === 1) result.add(memo);
    }
  }
  if (total < 10 || unique * 5 < total * 4) result.clear();
  return result;
}

function clusters(matches: Payment[], reference: boolean) {
  const window = reference ? 24 * 60 * 60 : 5 * 60;
  const runs: { payments: Receipt[]; gapSeconds: number; extraCount: number }[] = [];
  let previous = -Infinity;
  let quickGaps = 0;
  for (const batch of groupBy(matches, (p) => p.hash).values()) {
    const { hash, at } = batch[0];
    const time = Date.parse(at) / 1_000;
    const gap = time - previous;
    previous = time;
    if (gap > window) {
      runs.push({ payments: [{ hash, at }], gapSeconds: 0, extraCount: 0 });
      continue;
    }
    // Routine detection spans all runs, not just this burst.
    if (!reference && ++quickGaps > 5) return [];
    const run = runs.at(-1)!;
    run.payments.push({ hash, at });
    run.gapSeconds = Math.max(run.gapSeconds, gap);
    run.extraCount += batch.length;
  }
  return runs;
}

function extra(amount: string, count: number) {
  const units = BigInt(amount.replace(".", "")) * BigInt(count);
  const digits = units.toString().padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`;
}

function findRepeats(payments: Payment[]) {
  const refs = references(payments);
  const findings: Finding[] = [];
  for (const matches of groupBy(payments, paymentKey).values()) {
    if (matches.length < 2) continue;
    const { recipient, asset, amount, memo } = matches[0];
    const reference = memo !== null && refs.has(memo);
    for (const run of clusters(matches, reference)) {
      if (!run.extraCount) continue;
      findings.push({
        level: reference ? "LIKELY" : "POSSIBLE",
        recipient,
        asset,
        amount,
        memo,
        extra: extra(amount, run.extraCount),
        gapSeconds: run.gapSeconds,
        payments: run.payments,
      });
    }
  }
  return findings.sort(
    (a, b) =>
      a.level.localeCompare(b.level) || b.payments.at(-1)!.at.localeCompare(a.payments.at(-1)!.at),
  );
}

// Escape terminal controls and directional overrides without losing their values in JSON.
function print(line: string) {
  console.log(
    line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) =>
      char
        .split("")
        .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
        .join(""),
    ),
  );
}

export async function scan(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      horizon: { type: "string", default: "https://horizon.stellar.org" },
      limit: { type: "string", default: "1000" },
      json: { type: "boolean" },
    },
  });
  const [address] = positionals;
  if (positionals.length !== 1 || !StrKey.isValidEd25519PublicKey(address)) {
    throw new Error(
      "Usage: algol scan ADDRESS [--horizon URL] [--limit N] [--json]. Use a Stellar account address.",
    );
  }
  const limit = Number(values.limit);
  if (!/^\d+$/.test(values.limit) || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error("--limit must be a positive integer.");
  const { network, payments, reachedEnd } = await history(new URL(values.horizon), address, limit);
  const from = payments[0]?.at ?? null;
  const to = payments.at(-1)?.at ?? null;
  const findings = findRepeats(payments);
  // All LIKELY findings precede the POSSIBLE ones, which are newest first.
  const likelyCount = findings.findLastIndex((f) => f.level === "LIKELY") + 1;
  const noisy = findings.length - likelyCount > 5;
  if (values.json) {
    print(
      JSON.stringify({
        version: 1,
        network,
        address,
        checked: payments.length,
        from,
        to,
        reachedEnd,
        noisy,
        findings,
      }),
    );
  } else {
    print(`${address} on ${network}`);
    print(
      `Checked ${payments.length} outgoing payment${payments.length === 1 ? "" : "s"}${from ? ` from ${from} to ${to}` : ""}.`,
    );
    print(
      reachedEnd
        ? "No older records available on this server; its history may be limited."
        : "Older records left unread. The oldest transaction read was excluded in case it was cut short.",
    );
    print(
      `${findings.length} finding${findings.length === 1 ? "" : "s"}. A finding is a reason to look, not proof of a double payment.`,
    );
    if (noisy)
      print(
        "Noisy account: repeats can be normal for bots sending dust, but they can also signal repeated payout errors.",
      );
    const shown = Math.min(findings.length, likelyCount + 10);
    for (let i = 0; i < shown; i++) {
      const f = findings[i];
      print(`${f.level}: ${f.amount} ${f.asset} to ${f.recipient}, memo ${f.memo ?? "none"}`);
      print(`  Extra: ${f.extra} ${f.asset}. Longest gap: ${f.gapSeconds}s. Compare:`);
      for (const { hash, at } of f.payments) print(`  ${at}  ${hash}`);
    }
    const omitted = findings.length - shown;
    if (omitted)
      print(
        `Omitted ${omitted} older POSSIBLE finding${omitted === 1 ? "" : "s"}. Use --json to see all findings.`,
      );
  }
  return findings.length ? 1 : 0;
}
