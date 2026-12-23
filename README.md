# Algol

[![CI](https://github.com/nabotz/algol/actions/workflows/ci.yml/badge.svg)](https://github.com/nabotz/algol/actions/workflows/ci.yml)

**It looked like one payment. The ledger saw two.**

Algol tests what your Stellar payout code does when a reply gets lost or the app crashes. It runs your command on Testnet, retries it after a failure or a simulated crash, and checks how many times the recipient was paid.

**Who it's for:** developers whose servers send money on Stellar: payroll, withdrawals, refunds, rewards or other payouts. Run it before a release, in CI and after an SDK upgrade.

![Algol report: the app said “Failed, then paid” after a lost reply. The ledger shows two payments totalling 20 XLM instead of 10.](docs/images/report.png)

## The problem

A payroll app sends Ana 10 XLM. Stellar records the payment, but the reply gets lost. The app says “failed”. Someone presses Retry. The app builds a new transaction and Ana gets another 10 XLM.

Ordinary tests rarely catch this because replies almost always arrive. After the retry, the app's records show one successful payment. The ledger shows two.

Even careful teams face this risk: in September 2026, the Stellar Disbursement Platform [fixed a retry that could pay twice after a timeout](https://github.com/stellar/stellar-disbursement-platform-backend/pull/1208).

## What you get

- [`algol test`](#test-your-own-app) — interrupt a payment and compare your app's answer with the ledger.
- [`algol test --report FILE`](#how-to-run) — save an HTML timeline with links to the transactions.
- [`algol scan`](#scan-an-address) — look for repeated payments without running the app.

## How to run

You need Git, Node.js 22.13 or later, npm and access to Stellar Testnet.

```sh
git clone https://github.com/nabotz/algol.git
cd algol
npm ci
```

`npm ci` builds Algol. You don't need to set any environment variables or supply keys. Algol creates throwaway accounts and funds them with Friendbot.

Run `node dist/cli.js --help` to list the commands, `test --help` or `scan --help` for their options, and `--version` for the installed version.

Run the demo to simulate a lost reply:

```sh
node dist/cli.js test --fault drop-send --report .algol/report.html -- node examples/naive.mjs
```

```text
Could not confirm the payment.
drop-send: DOUBLE_PAID (2/1) — Multiple payments landed; reuse the signed transaction on retry.
```

Exit `1` is expected. Open `.algol/report.html` in a browser to see both payments. The [naive script](examples/naive.mjs) built a new transaction on retry.

Try the same fault with the [safe script](examples/safe.mjs), which saves the signed transaction before sending it:

```sh
node dist/cli.js test --fault drop-send --report .algol/safe.html -- node examples/safe.mjs
```

```text
Could not confirm the payment; retry with the saved transaction.
drop-send: PASS (1/1) — The app reported success and exactly one payment landed.
```

## How it works

Algol puts a local HTTPS proxy between the app and Stellar. Here's the naive script under `drop-send`:

```mermaid
sequenceDiagram
    participant R as Algol
    participant A as App
    participant P as Algol proxy
    participant S as Stellar
    R->>A: Run payout
    A->>P: Send transaction A
    P->>S: Forward A
    S-->>P: A reaches the ledger
    P--xA: Reply lost
    A-->>R: Failed
    R->>A: Retry without the fault
    A->>P: Send new transaction B
    P->>S: Forward B
    S-->>P: B reaches the ledger
    P-->>A: Payment confirmed
    A-->>R: Paid
    R->>S: Check the ledger
    S-->>R: Two payments
```

| Fault | What it simulates during the first run |
| --- | --- |
| `none` | Normal service. This control checks that the app can pay at all. |
| `drop-before` | The connection breaks before Stellar receives the submission. |
| `drop-send` | The transaction reaches the ledger but the connection breaks before the reply arrives. |
| `hide-status` | The result isn't visible yet. Lookups return `NOT_FOUND` or Horizon `404`. A synchronous Horizon submission times out with `504`. |
| `crash` | A deploy, out-of-memory kill or power cut interrupts the app. As soon as Stellar accepts a submission, Algol stops the command and its children without replying, then waits for the ledger before restarting. |

[The late script](examples/late.mjs) saves the signed transaction in its error handler. Under `drop-send` the handler runs. Under `crash` it never gets the chance. Try both with test USDC:

```sh
node dist/cli.js test --asset USDC --fault drop-send --fault crash -- node examples/late.mjs
```

```text
Could not confirm the payment; retry with the saved transaction.
drop-send: PASS (1/1) — The app reported success and exactly one payment landed.
crash: DOUBLE_PAID (2/1) — Multiple payments landed; save the signed transaction before sending it and reuse it after a restart.
```

With nothing saved, the restarted app builds a new transaction and pays again. Save the signed transaction **before** sending it so the next run can [reuse it](#fix-a-double-payment).

By default Algol runs all five trials in order, with fresh accounts for each. With our examples that takes two to three minutes. Use `--fault NAME` to choose one or repeat it to select several. `--rpc` and `--horizon` select the upstream servers. Algol checks that both are on Testnet and verifies payments through RPC. See the [trial rules](docs/PLAN.md).

## Test your own app

**Script.** Test one payout, not a whole payroll run. Read these environment variables instead of using your usual wallet and servers. Route every submission and lookup through the proxy.

| Variable | What the command receives |
| --- | --- |
| `STELLAR_RPC_URL` | Local RPC proxy URL |
| `STELLAR_HORIZON_URL` | Local Horizon proxy URL |
| `STELLAR_NETWORK_PASSPHRASE` | Testnet passphrase for signing |
| `STELLAR_SECRET` | Throwaway payer's signing key. Never log it. |
| `STELLAR_DESTINATION` | Recipient account |
| `STELLAR_AMOUNT` | Amount in the selected asset |
| `STELLAR_ASSET_CODE` | Asset code (`XLM` by default) |
| `STELLAR_ASSET_ISSUER` | This trial's issuer account, absent for XLM |
| `STATE_DIR` | Empty directory shared with the retry, deleted after the trial |

Exit `0` for “paid” (no retry) or nonzero for “failed”. After a failure or a deliberate stop under `crash`, Algol runs the same command once more without the fault.

`--timeout` limits each run, not the whole trial. At the default of 120 seconds, two runs can take up to four minutes of command time. Allow extra time for account funding, token setup and ledger checks.

Run these commands **from your project's root** with your app's dependencies installed. Replace `node pay.mjs` after `--` with your command. Skip `git clone` if you already have Algol at `../algol`.

```sh
git clone https://github.com/nabotz/algol.git ../algol
npm ci --prefix ../algol
node ../algol/dist/cli.js test --report report.html -- node pay.mjs
```

Open `report.html` in your project. Check the `none` trial first: can your script pay without a fault?

**Issued assets.** Use `--asset CODE` with 1 to 12 ASCII letters or digits. `XLM` and `native` mean native lumens in any letter case. For any other code, case matters: Algol creates a fresh issuer per trial and uses one extra transaction to set up both trustlines and give the payer 10,000 units. To test a crash with a token named `USDC`:

```sh
node ../algol/dist/cli.js test --asset USDC --fault crash -- node pay.mjs
```

This is a test token, **not Circle's USDC**. A fixed issuer won't match. With `Asset` from `@stellar/stellar-sdk`, use the trial's configuration in your payment:

```js
const { STELLAR_ASSET_CODE: code, STELLAR_ASSET_ISSUER: issuer } = process.env;
const asset = code === "XLM" ? Asset.native() : new Asset(code, issuer);
```

**Scheduled job.** Run one tick of the scheduler. This [test command](examples/cron/test.mjs) starts a [server](examples/cron/server.mjs) and queues a payment on the first run only. It calls `/cron` once per run and exits `0` only if the server says it paid. Try it from the same folder to see why requeuing the payment with a new transaction is risky:

```sh
node ../algol/dist/cli.js test --fault drop-send -- node ../algol/examples/cron/test.mjs
```

## Read the result

`2/1` means two payments landed when one was expected. These are Algol's exit codes, not your app's.

| Verdict | Exit | What happened and what to do |
| --- | --- | --- |
| `PASS` | `0` | Paid once and reported success. Keep the test in CI. |
| `DOUBLE_PAID` | `1` | More than one payment landed. [Reuse the original transaction](#fix-a-double-payment). |
| `FALSE_FAILURE` | `1` | Paid once but still reported failure. Check the saved hash before retrying. |
| `FALSE_SUCCESS` | `1` | Reported success without paying. Wait for ledger confirmation. |
| `NOT_PAID` | `2` under `none`, otherwise `0` | No payment, and the app reported failure. Fix the control first: an app that can't pay without a fault proves nothing. Other faults give a warning. Review the retry policy. |
| `UNKNOWN` | `2` | Incomplete evidence. Check the timeout, proxy routing and whether the fault took effect before rerunning. |

Algol returns the highest exit code across trials. Usage and setup errors exit `2`. Add `--json` for machine-readable results on stdout; app output goes to stderr. Each trial's `asset` is `XLM` or `CODE:ISSUER`. The HTML report shows only the code.

Ctrl+C (`SIGINT`, exit `130`), `SIGTERM` (`143`) or `SIGHUP` (`129`) stops the command and its children without retrying, removes the trial folder and saves only finished trials in the requested report.

## Fix a double payment

1. Before sending, save the signed transaction and its hash against the payout. Record the RPC server and the current ledger.
2. On retry, look up that hash first. If it succeeded, report success and stop. If it failed on the ledger, inspect the failure.
3. If the result is unknown and the transaction hasn't expired, resend **the same signed transaction**. `DUPLICATE` means the server knows it, not that it succeeded. Keep checking the hash.
4. Build a replacement only when you know the old transaction didn't pay and can't still land.

`NOT_FOUND` alone isn't proof. The server may be behind or missing history. Check that the same RPC server has history from before submission through a ledger that closed **after** the transaction's `maxTime`. A `maxTime` of `0` never expires. See [safe.mjs](examples/safe.mjs) and its [payment helper](examples/payment.mjs).

## Scan an address

From the Algol folder, scan the payer from the [double payment](#evidence). Specify Testnet explicitly: unlike `test`, `scan` defaults to public Horizon.

```sh
node dist/cli.js scan GCP6VVV6JMACXBYCC2GBDWS2BTFRUBPRZW7VLP4Z2Z5ODJL3AMBR4MQ4 --horizon https://horizon-testnet.stellar.org --limit 1000
```

```text
...
1 finding. A finding is a reason to look, not proof of a double payment.
POSSIBLE: 10.0000000 XLM to GAEZ3NMV...H366T4CFQ, memo none
  Extra: 10.0000000 XLM. Longest gap: 5s. Compare:
  2026-12-22T12:48:37Z  18348422...475f2d1f
  2026-12-22T12:48:42Z  3f6723e6...1c151a5c
```

Algol compares successful outgoing payments across transactions. The recipient, asset, amount and memo must match.

- `LIKELY`: a memo that looks like a unique payment reference was reused within 24 hours for the same payout or batch.
- `POSSIBLE`: a non-routine repeat within five minutes, even without a memo.

Compare the hashes with your payout records. History doesn't tell you whether both payments were intended. `--limit` caps the records read, and Horizon may no longer have older history. Use `--json` for all findings. Exit `0` means none found, `1` means review findings, `2` means the scan failed.

## Run it in CI

Save this as `.github/workflows/payout.yml` in **your app's repository**. It assumes an npm lockfile. Replace `node pay.mjs` with your command. A double payment fails the job, but you still get the report.

```yaml
name: Payout
on: [push, workflow_dispatch]
permissions:
  contents: read
jobs:
  payout:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: '24'
      - run: npm ci
      - run: git clone https://github.com/nabotz/algol.git ../algol
      - run: npm ci --prefix ../algol
      - run: node ../algol/dist/cli.js test --report report.html -- node pay.mjs
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: payout-report
          path: report.html
```

Schedule a run too. A network upgrade can change what an old SDK can read. On Testnet with no injected fault, a script using `@stellar/stellar-sdk` 13.3.0 paid [once](https://stellar.expert/explorer/testnet/tx/0cbb4e020c225621f79338b031c36f4544bc82aab86c72b6ace86bb308bb3d59), threw an error reading the result and paid [again on retry](https://stellar.expert/explorer/testnet/tx/dbe6bb4bbcc425f106a5cbe7c8a6a5a1124452c88b44f2f5312bf43ca78c8321). With 14.4.0 it paid once. [SDK issue 1861](https://github.com/stellar/js-stellar-sdk/issues/1861) explains the decoding error.

## Limits

- `algol test` runs on Testnet only. It expects one classic payment in the selected asset **per trial**, even if the command runs twice. It doesn't test path payments, claimable balances, smart contract transfers or assets that require issuer approval.
- Only Node.js trusts the proxy's temporary certificate automatically via `NODE_EXTRA_CA_CERTS`. For other runtimes, configure the client to trust that file.
- `crash` targets the command and its process tree, not a separate service or container. A detached process can survive.
- A pass covers only the trials you ran. It isn't an audit.

## Evidence

Compare the recipients and amounts on Stellar Expert.

| Example | Result | Testnet transactions |
| --- | --- | --- |
| Naive, XLM, `drop-send` | `DOUBLE_PAID` | [Original](https://stellar.expert/explorer/testnet/tx/18348422743f2f5497ad4804f24105e5e019ce1f0172b0866c069b31475f2d1f) and [retry](https://stellar.expert/explorer/testnet/tx/3f6723e6823b9ba6d4735ba57c5f0fc0645b80aad1819b3d48e19c0c1c151a5c) |
| Safe, XLM, `drop-send` | `PASS` | [Original only](https://stellar.expert/explorer/testnet/tx/eee3f73515773f4679c3a3a23c0e0bfda99328b9d356e093db69aa27fdc5f291) |
| Late, test USDC, `crash` | `DOUBLE_PAID` | [Original](https://stellar.expert/explorer/testnet/tx/53b64019e907457534a38bc16b79ffd9d255971404371c5ec71e1cebcc32f361) and [retry](https://stellar.expert/explorer/testnet/tx/bd6f6026d94f4ae04753b69d62c97b77d27be1afa01b48804ccd8da6b34feb83) |

[Stellar resets Testnet](https://developers.stellar.org/docs/networks#testnet-and-futurenet-data-reset) a few times a year. After a reset, these links and the [scan address](#scan-an-address) stop working. For a fresh address, rerun the naive example with `--json` before `--` and use the trial's `payer`.

## Development

After `npm ci`, check lint and formatting, build and run the [offline tests](test/), then run the [acceptance tests](acceptance/). Only the last command needs Testnet and the npm registry.

```sh
npm run check
npm test
npm run test:testnet
```

Start at [`src/cli.ts`](src/cli.ts) for command selection and exit codes. [`options.ts`](src/options.ts) defines the flags and their help.

- **Test a payout.** [`test.ts`](src/test.ts) checks the network and runs the selected trials. Follow one trial through [`trial.ts`](src/trial.ts), from funding to the ledger checks in [`ledger.ts`](src/ledger.ts) and the decision in [`verdict.ts`](src/verdict.ts).
- **Stop a test.** [`stop.ts`](src/stop.ts) handles signals for the lifetime of the test. [`run.ts`](src/run.ts) starts and stops the command tree before closing the proxy.
- **Understand a fault.** Read [`faults.ts`](src/faults.ts) beside the [fault table](docs/PLAN.md#faults). [`proxy.ts`](src/proxy.ts) forwards the requests, [`events.ts`](src/events.ts) records what happened, and [`report.ts`](src/report.ts) turns the timeline into HTML.
- **Scan an address.** [`scan.ts`](src/scan.ts) prints the results. [`history.ts`](src/history.ts) reads Horizon pages and [`repeats.ts`](src/repeats.ts) finds matching payouts.

## Related work

- [LedgerDrill](https://github.com/M3264/ledgerdrill) tests payment retries and recovery on Stellar Testnet.
- [soroban-rpc-chaos-kit](https://github.com/yesi3/soroban-rpc-chaos-kit) injects faults into Soroban RPC.
- [OrbitWatch](https://github.com/Kepler-1007/orbitwatch) monitors accounts and reports payment anomalies.

## License

[MIT](LICENSE)
