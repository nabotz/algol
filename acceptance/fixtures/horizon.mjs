// A payment script that uses Horizon the way an existing app does: no allowHttp, no Algol code.
// Usage: node horizon.mjs MODE
//   naive        submits, and builds a new payment on every run
//   safe         saves the signed transaction, looks it up on the next run, resends the same one
//   async        like naive, but submits through /transactions_async and polls
//   both         pays once through Horizon and once through RPC in the same run
//   underfunded  sends more than the account has, so the payment fails on the ledger
//   refused      uses a wrong sequence number, so the transaction never reaches a ledger
//   rpc          pays once through RPC, also without allowHttp
//   gives-up     tries once, and never again after a failure
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  Account,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
} from "@stellar/stellar-sdk";

const mode = process.argv[2];
const env = process.env;
const payer = Keypair.fromSecret(env.STELLAR_SECRET);
const horizon = new Horizon.Server(env.STELLAR_HORIZON_URL);

async function build({ amount = env.STELLAR_AMOUNT, skip = 0n, seconds = 120 } = {}) {
  const { sequence } = await horizon.loadAccount(payer.publicKey());
  const source = new Account(payer.publicKey(), String(BigInt(sequence) + skip));
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.payment({ destination: env.STELLAR_DESTINATION, asset: Asset.native(), amount }),
    )
    .setTimeout(seconds)
    .build();
  tx.sign(payer);
  return tx;
}

async function find(hash) {
  try {
    return await horizon.transactions().transaction(hash).call();
  } catch (error) {
    if (error?.response?.status === 404) return undefined;
    throw error;
  }
}

async function paySafely() {
  const file = join(env.STATE_DIR, "payment.xdr");
  if (!existsSync(file)) writeFileSync(file, (await build()).toXdr());
  const tx = TransactionBuilder.fromXdr(readFileSync(file, "utf8"), env.STELLAR_NETWORK_PASSPHRASE);
  const landed = await find(Buffer.from(tx.hash()).toString("hex"));
  if (!landed) return horizon.submitTransaction(tx);
  if (!landed.successful) throw new Error("payment failed on the ledger");
}

async function payAsync() {
  const { hash } = await horizon.submitAsyncTransaction(await build());
  for (let i = 0; i < 40; i++) {
    const landed = await find(hash);
    if (landed) return;
    await sleep(1000);
  }
  throw new Error("payment not confirmed");
}

async function payOverRpc() {
  const server = new rpc.Server(env.STELLAR_RPC_URL);
  const { hash } = await server.sendTransaction(await build());
  const { status } = await server.pollTransaction(hash, { attempts: 40 });
  if (status !== "SUCCESS") throw new Error("payment not confirmed");
}

const modes = {
  naive: async () => horizon.submitTransaction(await build()),
  safe: paySafely,
  async: payAsync,
  both: async () => {
    await horizon.submitTransaction(await build());
    await payOverRpc();
  },
  underfunded: async () => horizon.submitTransaction(await build({ amount: "1000000" })),
  refused: async () => horizon.submitTransaction(await build({ skip: 5n, seconds: 600 })),
  rpc: payOverRpc,
  "gives-up": async () => {
    const marker = join(env.STATE_DIR, "tried");
    if (existsSync(marker)) throw new Error("not trying again");
    writeFileSync(marker, "");
    await horizon.submitTransaction(await build());
  },
};

try {
  await modes[mode]();
} catch (error) {
  console.error("payment failed:", error?.response?.data?.extras?.result_codes ?? error.message);
  process.exitCode = 1;
}
