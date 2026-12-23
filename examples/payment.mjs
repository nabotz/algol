import { setTimeout as sleep } from "node:timers/promises";
import { Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";

const env = process.env;
const { STELLAR_ASSET_CODE: code = "XLM", STELLAR_ASSET_ISSUER: issuer } = env;
const asset = code === "XLM" ? Asset.native() : new Asset(code, issuer);
export const server = new rpc.Server(env.STELLAR_RPC_URL);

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
