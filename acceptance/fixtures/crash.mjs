// Payout apps for the crash fault. Usage: node crash.mjs MODE
//   late    saves the hash of its payment only in the error handler, and looks it up on the next run
//   parent  lets a child process pay, as npm does. On the next run it fails if that child is still alive
//   child   used by parent: pays, and writes a heartbeat as long as it lives
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";

const mode = process.argv[2];
const env = process.env;
const server = new rpc.Server(env.STELLAR_RPC_URL);

async function build() {
  const payer = Keypair.fromSecret(env.STELLAR_SECRET);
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
    .setTimeout(60)
    .build();
  tx.sign(payer);
  return tx;
}

async function confirm(hash) {
  for (let i = 0; i < 40; i++) {
    const { status } = await server.getTransaction(hash);
    if (status === "SUCCESS") return;
    if (status === "FAILED") break;
    await sleep(1000);
  }
  throw new Error("payment not confirmed");
}

async function late() {
  const file = join(env.STATE_DIR, "hash");
  if (existsSync(file)) return confirm(readFileSync(file, "utf8"));
  const tx = await build();
  try {
    await confirm((await server.sendTransaction(tx)).hash);
  } catch (error) {
    writeFileSync(file, Buffer.from(tx.hash()).toString("hex"));
    throw error;
  }
}

const heartbeat = join(env.STATE_DIR, "heartbeat");
async function parent() {
  if (existsSync(heartbeat)) {
    const before = readFileSync(heartbeat, "utf8");
    await sleep(2000);
    if (readFileSync(heartbeat, "utf8") !== before)
      throw new Error("the child of the first run is still alive");
    return;
  }
  const [code] = await once(
    spawn(process.execPath, [process.argv[1], "child"], { stdio: "inherit" }),
    "exit",
  );
  if (code !== 0) throw new Error("the child failed");
}

async function child() {
  const timer = setInterval(() => writeFileSync(heartbeat, String(Date.now())), 100);
  // A lost reply must not end the child: only being killed may stop the heartbeat.
  await confirm((await server.sendTransaction(await build())).hash).catch(() => sleep(60_000));
  clearInterval(timer);
}

try {
  await { late, parent, child }[mode]();
} catch (error) {
  console.error(error.message);
  process.exitCode = 9;
}
