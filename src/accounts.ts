import { setTimeout as sleep } from "node:timers/promises";
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  rpc,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { AlgolError, shareableReason } from "./errors.js";
import { field } from "./json.js";
import { poll } from "./poll.js";

const { SUCCESS, FAILED } = rpc.Api.GetTransactionStatus;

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
  throw new AlgolError(
    `Testnet Friendbot funding failed (${status ?? "no response"}); try again later.`,
  );
}

function accountKey(key: Keypair) {
  return xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: key.xdrAccountId() }));
}

export async function snapshot(
  server: rpc.Server,
  account: xdr.LedgerKey,
  minLedger: number,
  ...others: xdr.LedgerKey[]
) {
  const snapshots = poll(Date.now() + 30_000, () => server.getLedgerEntries(account, ...others));
  for await (const { entries, latestLedger } of snapshots) {
    const entry = entries.find(({ key }) => key.equals(account));
    if (
      latestLedger >= minLedger &&
      entries.length === 1 + others.length &&
      entry?.val.type === "account"
    ) {
      return { ledger: latestLedger, sequence: entry.val.value.seqNum };
    }
  }
  const when = minLedger ? ` at or after ledger ${minLedger}` : "";
  throw new AlgolError(`RPC could not read the required accounts${when} in time.`);
}

async function confirmSetup(server: rpc.Server, tx: Transaction) {
  const hash = Buffer.from(tx.hash()).toString("hex");
  const maxTime = Number(tx.timeBounds?.maxTime);
  const deadline = Date.now() + 90_000;
  let retryAt = 0;
  while (Date.now() < deadline) {
    if (Date.now() >= retryAt && Date.now() <= maxTime * 1_000) {
      // Even a refusal on resend tells us nothing about the first submission.
      const reply = await server.sendTransaction(tx).catch(() => undefined);
      retryAt = Date.now() + (reply ? 5_000 : 1_000);
    }
    const result = await server.getTransaction(hash).catch(() => undefined);
    if (result) {
      const ledger = setupLedger(result, hash, maxTime);
      if (ledger !== undefined) return ledger;
    }
    await sleep(1_000);
  }
  throw new AlgolError("The setup transaction could not be confirmed in time.");
}

function setupLedger(result: rpc.Api.GetTransactionResponse, hash: string, maxTime: number) {
  if (result.status === SUCCESS) {
    const landed = TransactionBuilder.fromXdr(result.envelopeXdr, Networks.TESTNET);
    if (Buffer.from(landed.hash()).toString("hex") !== hash)
      throw new AlgolError("RPC returned a different setup transaction.");
    return result.ledger;
  }
  if (result.status === FAILED) throw new AlgolError("The setup transaction failed on the ledger.");
  if (result.latestLedgerCloseTime > maxTime)
    throw new AlgolError("The setup transaction expired without confirmation.");
  return undefined;
}

async function waitForHistory(horizon: URL, ledger: number) {
  const roots = poll(Date.now() + 30_000, async (): Promise<unknown> => {
    const response = await fetch(horizon, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return response.json();
    await response.body?.cancel();
    return undefined;
  });
  for await (const root of roots) {
    if (root === null) throw new Error("Missing Horizon root.");
    const network = field(root, "network_passphrase");
    if (network !== undefined && network !== Networks.TESTNET)
      throw new AlgolError("Horizon is not on Stellar Testnet.");
    const latest = field(root, "history_latest_ledger");
    if ((typeof latest === "number" || typeof latest === "string") && Number(latest) >= ledger)
      return;
  }
  throw new AlgolError(`Horizon history did not reach setup ledger ${ledger} in time.`);
}

export type Accounts = {
  asset: Asset;
  payer: Keypair;
  recipient: string;
  payerKey: xdr.LedgerKey;
  before: { ledger: number; sequence: bigint };
};

export async function setup(server: rpc.Server, horizon: URL, code: string): Promise<Accounts> {
  const payer = Keypair.random();
  const recipient = Keypair.random();
  const issuer = code === "XLM" ? undefined : Keypair.random();
  const asset = new Asset(code, issuer?.publicKey());
  const payerKey = accountKey(payer);
  const recipientKey = accountKey(recipient);
  try {
    const accounts = issuer ? [payer, recipient, issuer] : [payer, recipient];
    await Promise.all(accounts.map((key) => fund(key.publicKey())));
    let ledger = 0;
    if (issuer) {
      const { sequence } = await snapshot(server, accountKey(issuer), 0, payerKey, recipientKey);
      const source = new Account(issuer.publicKey(), sequence.toString());
      const tx = new TransactionBuilder(source, {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(Operation.changeTrust({ asset, source: payer.publicKey() }))
        .addOperation(Operation.changeTrust({ asset, source: recipient.publicKey() }))
        .addOperation(Operation.payment({ asset, destination: payer.publicKey(), amount: "10000" }))
        .setTimeout(60)
        .build();
      tx.sign(issuer, payer, recipient);
      ledger = await confirmSetup(server, tx);
      await waitForHistory(horizon, ledger);
    }
    const before = await snapshot(server, payerKey, ledger, recipientKey);
    return { payer, recipient: recipient.publicKey(), payerKey, before, asset };
  } catch (error) {
    if (!issuer) throw error;
    const reason = shareableReason(error, "Check the Testnet servers.");
    throw new AlgolError(`The test asset could not be prepared. ${reason}`);
  }
}
