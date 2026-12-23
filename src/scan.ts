import { parseArgs } from "node:util";
import { StrKey } from "@stellar/stellar-sdk";
import { history } from "./history.js";
import { findRepeats, type Finding } from "./repeats.js";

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

function scanOptions(args: string[]) {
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
  return { address, limit, horizon: new URL(values.horizon), json: values.json };
}

export async function scan(args: string[]) {
  const { address, limit, horizon, json } = scanOptions(args);
  const { network, payments, reachedEnd } = await history(horizon, address, limit);
  const from = payments[0]?.at ?? null;
  const to = payments.at(-1)?.at ?? null;
  const findings = findRepeats(payments);
  // All LIKELY findings precede the POSSIBLE ones, which are newest first.
  const likelyCount = findings.findLastIndex((f) => f.level === "LIKELY") + 1;
  const noisy = findings.length - likelyCount > 5;
  if (json) {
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
      `Checked ${payments.length} outgoing payment${payments.length === 1 ? "" : "s"}${from && to ? ` from ${from} to ${to}` : ""}.`,
    );
    print(
      reachedEnd
        ? "No older records available on this server; its history may be limited."
        : "Older records left unread. The oldest transaction read was excluded in case it was cut short.",
    );
    printFindings(findings, likelyCount, noisy);
  }
  return findings.length ? 1 : 0;
}

function printFindings(findings: Finding[], likelyCount: number, noisy: boolean) {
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
