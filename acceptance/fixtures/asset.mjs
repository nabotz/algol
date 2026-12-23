// A payout app for --asset. Like many payout apps, it reads its balance from Horizon before it pays.
// Exits with 4 when the balance is not what Algol promises, and with 5 when the recipient does not trust the asset.
// Usage: node asset.mjs MODE
//   three-times  pays the requested asset three times in a row
//   xlm          pays XLM, whatever it was asked to pay
//   own-issuer   pays a token with the right code from the wrong issuer, which the recipient does not trust
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

const mode = process.argv[2];
const env = process.env;
const payer = Keypair.fromSecret(env.STELLAR_SECRET);
const horizon = new Horizon.Server(env.STELLAR_HORIZON_URL);
const [asset, times] = {
  "three-times": () => [new Asset(env.STELLAR_ASSET_CODE, env.STELLAR_ASSET_ISSUER), 3],
  xlm: () => [Asset.native(), 1],
  "own-issuer": () => [new Asset(env.STELLAR_ASSET_CODE, payer.publicKey()), 1],
}[mode]();

const account = await horizon.loadAccount(payer.publicKey());
const held = account.balances.find(
  (b) => b.asset_code === env.STELLAR_ASSET_CODE && b.asset_issuer === env.STELLAR_ASSET_ISSUER,
);
if (held?.balance !== "10000.0000000") {
  console.error(`unexpected balance: ${held?.balance ?? "no trustline"}`);
  process.exit(4);
}
try {
  for (let i = 0; i < times; i++) {
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
    })
      .addOperation(
        Operation.payment({
          destination: env.STELLAR_DESTINATION,
          asset,
          amount: env.STELLAR_AMOUNT,
        }),
      )
      .setTimeout(120)
      .build();
    tx.sign(payer);
    await horizon.submitTransaction(tx);
  }
} catch (error) {
  const codes = error?.response?.data?.extras?.result_codes;
  console.error("payment failed:", codes ?? error.message);
  process.exitCode = codes?.operations?.includes("op_no_trust") ? 5 : 1;
}
