// Pays once through RPC, waits until the public server knows the payment, then asks the given server about it
// an exact number of times. Reports failure on the first run and success on the second.
// Usage: node lookups.mjs COUNT
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";

const env = process.env;
const marker = join(env.STATE_DIR, "paid");
if (existsSync(marker)) process.exit(0);

const payer = Keypair.fromSecret(env.STELLAR_SECRET);
const server = new rpc.Server(env.STELLAR_RPC_URL);
const direct = new rpc.Server("https://soroban-testnet.stellar.org");
const tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
  fee: BASE_FEE,
  networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
})
  .addOperation(
    Operation.payment({
      destination: env.STELLAR_DESTINATION,
      asset: Asset.native(),
      amount: env.STELLAR_AMOUNT,
    }),
  )
  .setTimeout(120)
  .build();
tx.sign(payer);
const { hash } = await server.sendTransaction(tx);
while ((await direct.getTransaction(hash)).status === "NOT_FOUND") await sleep(1000);
await sleep(3000);
for (let i = 0; i < Number(process.argv[2]); i++) await server.getTransaction(hash);
writeFileSync(marker, hash);
process.exit(1);
