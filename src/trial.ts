import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Networks } from "@stellar/stellar-sdk";
import { setup, type Accounts } from "./accounts.js";
import type { TrialEvent } from "./events.js";
import { amount, inspect, type Payment } from "./ledger.js";
import { startProxy, type ProxyConfig } from "./proxy.js";
import { runApp } from "./run.js";
import { active } from "./stop.js";
import { judge, type Fault, type Run, type Verdict } from "./verdict.js";

export type Trial = {
  fault: Fault;
  verdict: Verdict;
  reason: string;
  expected: number;
  paid: number;
  payer: string;
  recipient: string;
  amount: string;
  asset: string;
  finalLedger: number;
  faultHits: number;
  runs: Run[];
  txHashes: string[];
  events: TrialEvent[];
  payments: Payment[];
};

export async function trial(
  config: ProxyConfig & { bundle: string; assetCode: string },
  fault: Fault,
  command: string[],
  timeout: number,
): Promise<Trial> {
  const accounts = await setup(config.rpc, config.horizon, config.assetCode);
  const payer = accounts.payer.publicKey();
  const { recipient, before, asset } = accounts;
  const dir = mkdtempSync(resolve(".algol", "trial-"));
  const remove = () => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  active.removeFolder = remove;
  try {
    const state = resolve(dir, "state");
    const caFile = resolve(dir, "ca.pem");
    mkdirSync(state);
    writeFileSync(caFile, config.bundle);
    const proxy = await startProxy(config, fault, before.ledger, timeout);
    const env = commandEnvironment(accounts, proxy, state, caFile);
    const runs = await runApp(proxy, command, env, timeout);
    const { paid, txHashes, finalLedger, problem, payments } = await inspect(
      config.rpc,
      accounts,
      proxy.submissions.values(),
      timeout,
    );
    const { faultHits } = proxy.evidence;
    const decision = judge({
      fault,
      runs,
      faultHits,
      paid,
      problem: proxy.evidence.problem ?? problem,
    });
    const events = [...proxy.events.values()];
    return {
      fault,
      ...decision,
      expected: 1,
      paid,
      payer,
      recipient,
      amount,
      asset: asset.isNative() ? "XLM" : asset.toString(),
      finalLedger,
      faultHits,
      runs,
      txHashes,
      events,
      payments,
    };
  } finally {
    active.removeFolder = undefined;
    remove();
  }
}

function commandEnvironment(
  { payer, recipient, asset }: Accounts,
  { rpcUrl, horizonUrl }: { rpcUrl: string; horizonUrl: string },
  state: string,
  caFile: string,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_EXTRA_CA_CERTS: caFile,
    STELLAR_RPC_URL: rpcUrl,
    STELLAR_HORIZON_URL: horizonUrl,
    STELLAR_NETWORK_PASSPHRASE: Networks.TESTNET,
    STELLAR_SECRET: payer.secret(),
    STELLAR_DESTINATION: recipient,
    STELLAR_AMOUNT: amount,
    STELLAR_ASSET_CODE: asset.code,
    STELLAR_ASSET_ISSUER: asset.issuer,
    STATE_DIR: state,
  };
}
