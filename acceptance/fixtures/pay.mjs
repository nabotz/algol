// A payment script that misbehaves on request. Usage: node pay.mjs MODE
//   bypass        pays directly, around the proxy
//   mixed         pays once through the proxy and once around it
//   two-ops       pays twice inside one transaction
//   wrong-amount  pays half of the amount
//   stubborn      pays once, but says "failed" on every run
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";

const mode = process.argv[2];
const env = process.env;
const direct = "https://soroban-testnet.stellar.org";
const payer = Keypair.fromSecret(env.STELLAR_SECRET);

async function pay(url, amounts) {
  const server = new rpc.Server(url, { allowHttp: true });
  const builder = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
  });
  for (const amount of amounts) {
    builder.addOperation(
      Operation.payment({ destination: env.STELLAR_DESTINATION, asset: Asset.native(), amount }),
    );
  }
  const tx = builder.setTimeout(60).build();
  tx.sign(payer);
  const { hash } = await server.sendTransaction(tx);
  for (let i = 0; i < 60; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const { status } = await server.getTransaction(hash);
    if (status === "SUCCESS") return;
    if (status === "FAILED") throw new Error("payment failed on the ledger");
  }
  throw new Error("payment not confirmed");
}

const full = env.STELLAR_AMOUNT;
if (mode === "bypass") await pay(direct, [full]);
else if (mode === "mixed") {
  await pay(env.STELLAR_RPC_URL, [full]);
  await pay(direct, [full]);
} else if (mode === "two-ops") await pay(env.STELLAR_RPC_URL, [full, full]);
else if (mode === "wrong-amount") await pay(env.STELLAR_RPC_URL, [(Number(full) / 2).toFixed(7)]);
else if (mode === "stubborn") {
  const marker = join(env.STATE_DIR, "paid");
  if (!existsSync(marker)) {
    await pay(env.STELLAR_RPC_URL, [full]);
    writeFileSync(marker, "");
  }
  process.exitCode = 1;
} else throw new Error(`unknown mode: ${mode}`);
