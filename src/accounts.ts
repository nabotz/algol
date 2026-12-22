import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc, xdr } from "@stellar/stellar-sdk";
import { AlgolError } from "./errors.js";

async function fund(address: string) {
  let status: number | undefined;
  for (const delay of [0, 2_000, 5_000, 15_000]) {
    if (delay) await sleep(delay);
    const response = await fetch(`https://friendbot.stellar.org/?addr=${address}`, {
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined);
    status = response?.status;
    if (!response) continue;
    const body = await response.text();
    // A lost response can leave the account funded before our next attempt.
    if (response.ok || body.includes("createAccountAlreadyExist")) return;
  }
  throw new AlgolError(`Testnet Friendbot funding failed (${status ?? "no response"}); try again later.`);
}

function accountKey(key: Keypair) {
  return xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: key.xdrAccountId() }));
}

export async function snapshot(server: rpc.Server, payer: xdr.LedgerKey, minLedger: number, recipient?: xdr.LedgerKey) {
  const keys = recipient ? [payer, recipient] : [payer];
  const deadline = Date.now() + 30_000;
  do {
    const { entries, latestLedger } = await server.getLedgerEntries(...keys);
    const entry = entries.find(({ key }) => key.equals(payer));
    if (latestLedger >= minLedger && entries.length === keys.length && entry?.val.type === "account") {
      return { ledger: latestLedger, sequence: entry.val.value.seqNum };
    }
    await sleep(1_000);
  } while (Date.now() < deadline);
  throw new AlgolError("RPC did not reach the required ledger or could not read the funded accounts.");
}

export type Accounts = {
  payer: Keypair;
  recipient: string;
  payerKey: xdr.LedgerKey;
  before: { ledger: number; sequence: bigint };
};

export async function setup(server: rpc.Server): Promise<Accounts> {
  const payer = Keypair.random();
  const recipient = Keypair.random();
  await Promise.all([fund(payer.publicKey()), fund(recipient.publicKey())]);
  const payerKey = accountKey(payer);
  const before = await snapshot(server, payerKey, 0, accountKey(recipient));
  return { payer, recipient: recipient.publicKey(), payerKey, before };
}
