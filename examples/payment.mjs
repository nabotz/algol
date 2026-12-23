import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";

const env = process.env;
const { STELLAR_ASSET_CODE: code = "XLM", STELLAR_ASSET_ISSUER: issuer } = env;
const asset = code === "XLM" ? Asset.native() : new Asset(code, issuer);
const server = new rpc.Server(env.STELLAR_RPC_URL);

// For a new payment, submit(tx, save) decides when to save: before sending or only on failure.
export async function pay(submit) {
  const file = join(env.STATE_DIR, "payment.json");
  const rpcUrl = env.STELLAR_RPC_URL;
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const result = await server.getTransaction(saved.hash);
    if (result.status !== "NOT_FOUND") return result.status === "SUCCESS";

    const tx = TransactionBuilder.fromXdr(saved.envelope, env.STELLAR_NETWORK_PASSPHRASE);
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    const expired = maxTime > 0 && Number(result.latestLedgerCloseTime) > maxTime;
    if (!expired) return sendAndPoll(tx, 60);

    // Expiry rules out a future payment, not one missing from this server's history.
    const covered =
      saved.rpcUrl === rpcUrl &&
      result.oldestLedger <= saved.ledger &&
      result.latestLedger >= saved.ledger;
    if (!covered) return false;
  }

  const tx = await build();
  const { latestLedger: ledger } = await server.getHealth();
  const hash = Buffer.from(tx.hash()).toString("hex");
  function save() {
    writeFileSync(file, JSON.stringify({ rpcUrl, ledger, hash, envelope: tx.toXdr() }), {
      mode: 0o600,
    });
  }
  return submit(tx, save);
}

export async function build(destination = env.STELLAR_DESTINATION, amount = env.STELLAR_AMOUNT) {
  const payer = Keypair.fromSecret(env.STELLAR_SECRET);
  const account = await server.getAccount(payer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.payment({
        destination,
        asset,
        amount,
      }),
    )
    .setTimeout(60)
    .build();
  tx.sign(payer);
  return tx;
}

export async function sendAndPoll(tx, defaultSeconds) {
  const { hash, status } = await server.sendTransaction(tx);
  if (status !== "PENDING" && status !== "DUPLICATE") return false;
  const deadline = Date.now() + Number(env.POLL_SECONDS ?? defaultSeconds) * 1_000;
  while (Date.now() < deadline) {
    server.httpClient.defaults.timeout = Math.max(1, deadline - Date.now());
    const result = await server.getTransaction(hash);
    if (result.status !== "NOT_FOUND") return result.status === "SUCCESS";
    await sleep(Math.min(1_000, deadline - Date.now()));
  }
  return false;
}
