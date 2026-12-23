type Receipt = { hash: string; at: string };
type Payout = { recipient: string; asset: string; amount: string; memo: string | null };
export type Payment = Payout & Receipt;
export type Finding = Payout & {
  level: "LIKELY" | "POSSIBLE";
  extra: string;
  gapSeconds: number;
  payments: Receipt[];
};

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
      // Two or three sends can be retries; more suggest a recurring tag, not a reference.
      // Compare batches independent of order, retaining repeated operations.
      const batches = new Set<string>();
      for (const batch of transactions.values())
        batches.add(JSON.stringify(batch.map(paymentKey).sort()));
      if (batches.size === 1) result.add(memo);
    }
  }
  // Use at least ten transactions with memos to judge the account's usual pattern.
  // A memo looks like a unique payment reference if four in five transactions use a fresh one.
  if (total < 10 || unique * 5 < total * 4) result.clear();
  return result;
}

function clusters(matches: Payment[], reference: boolean) {
  // A reference links retries up to 24 hours apart. Otherwise look for repeats within five minutes.
  const window = reference ? 24 * 60 * 60 : 5 * 60;
  const runs: { payments: Receipt[]; gapSeconds: number; extraCount: number }[] = [];
  let previous = 0;
  let quickGaps = 0;
  for (const batch of groupBy(matches, (p) => p.hash).values()) {
    const { hash, at } = batch[0];
    const time = Date.parse(at) / 1_000;
    const gap = time - previous;
    previous = time;
    const run = runs.at(-1);
    if (!run || gap > window) {
      runs.push({ payments: [{ hash, at }], gapSeconds: 0, extraCount: 0 });
      continue;
    }
    // Only flag non-routine repeats: a sixth quick gap, even in another burst, rules them out.
    if (!reference && ++quickGaps > 5) return [];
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

export function findRepeats(payments: Payment[]) {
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
    (a, b) => a.level.localeCompare(b.level) || latestPayment(b).localeCompare(latestPayment(a)),
  );
}

function latestPayment({ payments }: Finding) {
  return payments[payments.length - 1].at;
}
