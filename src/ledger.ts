import {
  extractBaseAddress,
  FeeBumpTransaction,
  Networks,
  rpc,
  type Asset,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { snapshot, type Accounts } from "./accounts.js";
import { AlgolError, shareableReason } from "./errors.js";
import { poll } from "./poll.js";
import type { Testnet } from "./test.js";

const { NOT_FOUND, FAILED } = rpc.Api.GetTransactionStatus;
type Decoded = { hash: string; tx: Transaction };
type ExpectedPayment = { source: string; recipient: string; asset: Asset };

export const amount = "10.0000000";
export type Payment = { hash: string; ledger: number; at: string };
export type Submission = {
  hash: string;
  maxTime: number;
  needsLookup: boolean;
  receipt?: rpc.Api.GetTransactionResponse;
};

export function decode(envelope: string | xdr.TransactionEnvelope): Decoded {
  const tx = TransactionBuilder.fromXdr(envelope, Networks.TESTNET);
  const hash = Buffer.from(tx.hash()).toString("hex");
  return { hash, tx: tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx };
}

export function provesAbsence(
  result: rpc.Api.GetTransactionResponse,
  startLedger: number,
  maxTime: number,
) {
  return (
    result.status === NOT_FOUND &&
    maxTime > 0 &&
    result.oldestLedger <= startLedger &&
    result.latestLedger >= startLedger &&
    result.latestLedgerCloseTime > maxTime
  );
}

export async function resolveSubmission(
  { rpc: server, signal }: Testnet,
  sub: Submission,
  startLedger: number,
  deadline: number,
) {
  if (sub.receipt) return sub.receipt;
  const replies = poll(
    signal,
    deadline,
    async () => sub.receipt ?? server.getTransaction(sub.hash),
  );
  for await (const result of replies) {
    if (result.status !== NOT_FOUND || provesAbsence(result, startLedger, sub.maxTime)) {
      sub.receipt = result;
      break;
    }
  }
  return sub.receipt;
}

export async function inspect(
  network: Testnet,
  { payer, recipient, payerKey, before, asset }: Accounts,
  submissions: Iterable<Submission>,
  timeout: number,
) {
  const expected = { source: payer.publicKey(), recipient, asset };
  const payments: Payment[] = [];
  let finalLedger = before.ledger;
  let landed = 0n;
  let problem: string | undefined;
  const deadline = Date.now() + timeout;
  try {
    for (const sub of submissions) {
      if (!sub.needsLookup) continue;
      const result = await resolveSubmission(network, sub, before.ledger, deadline);
      if (!result) {
        problem = `RPC could not confirm the outcome of ${sub.hash} in time. Check the transaction before retrying.`;
        continue;
      }
      finalLedger = Math.max(finalLedger, result.latestLedger);
      if (result.status === NOT_FOUND) continue;

      // Count from the ledger envelope, not from a send reply or the app's logs.
      const transaction = decode(result.envelopeXdr);
      if (transaction.hash !== sub.hash)
        throw new AlgolError(
          "RPC returned a different transaction. Check the ledger before retrying.",
        );
      if (extractBaseAddress(transaction.tx.source) === expected.source) landed++;
      if (result.status === FAILED) continue;
      problem = collectPayments(transaction, result, expected, payments) ?? problem;
    }
    const after = await snapshot(network, payerKey, finalLedger);
    finalLedger = after.ledger;
    if (after.sequence - before.sequence !== landed) {
      problem ??=
        "The payer sequence does not match observed transactions; route every submission through the proxy.";
    }
  } catch (error) {
    network.signal.throwIfAborted();
    problem = shareableReason(
      error,
      "RPC could not verify the ledger evidence; check the transactions before retrying.",
    );
  }
  return {
    paid: payments.length,
    txHashes: payments.map((p) => p.hash),
    payments,
    finalLedger,
    problem,
  };
}

function collectPayments(
  { tx, hash }: Decoded,
  result: rpc.Api.GetSuccessfulTransactionResponse,
  { source, recipient, asset }: ExpectedPayment,
  payments: Payment[],
) {
  let problem: string | undefined;
  for (const op of tx.operations) {
    const fromPayer = extractBaseAddress(op.source ?? tx.source) === source;
    if (fromPayer && (op.type === "bumpSequence" || op.type === "invokeHostFunction")) {
      problem = `Run the trial with classic payments only; ${op.type} is unsupported.`;
    }
    if (!("destination" in op) || extractBaseAddress(op.destination) !== recipient) continue;
    if (fromPayer && op.type === "payment" && op.asset.equals(asset) && op.amount === amount) {
      const at = new Date(result.createdAt * 1_000).toISOString().replace(".000Z", "Z");
      payments.push({ hash, ledger: result.ledger, at });
    } else {
      problem = unexpectedPayment(asset);
    }
  }
  return problem;
}

function unexpectedPayment(asset: Asset) {
  return (
    `Expected one payment of ${amount} ${asset.code} from the payer. Check the transfer type, asset and amount.` +
    (asset.isNative() ? "" : " Use STELLAR_ASSET_ISSUER for the test asset.")
  );
}
