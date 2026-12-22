# Algol

**It looked like one payment. The ledger saw two.**

Algol tests what your Stellar payout code does when a reply gets lost. It runs your command on Testnet, retries it if it reports failure, and checks how many times the recipient was paid.

![Algol report: the app said “Failed, then paid” after a lost reply. The ledger shows two payments totalling 20 XLM instead of 10.](docs/images/report.png)

## The problem

A payroll app sends Ana 10 XLM. Stellar records the payment, but the reply gets lost. The app says “failed”. Someone presses Retry. The app builds a new transaction and Ana gets another 10 XLM.

Submitting a transaction and learning its result are separate steps. A lost reply doesn't undo the payment. To Stellar, the new transaction is a separate payment.

## What you get

- `algol test` — interrupt a payment and compare the app's answer with the ledger.
- `algol test --report FILE` — save a standalone HTML timeline with links to the transactions.
- `algol scan` — look for repeats in an account's outgoing payments without running the app.

## Quick start

You'll need Git, Node.js 22.12 or later, npm and access to Testnet. No wallet or keys: Algol creates throwaway accounts and funds them with Friendbot.

```sh
git clone https://github.com/nabotz/algol.git
cd algol
```

If you're following a pull request, switch to its branch now. `npm ci` builds the CLI.

```sh
npm ci
node dist/cli.js test --fault drop-send --report .algol/report.html -- node examples/naive.mjs
```

```text
Could not confirm the payment.
drop-send: DOUBLE_PAID (2/1) — Multiple payments landed; reuse the signed transaction on retry.
```

Exit `1` is expected. Open `.algol/report.html` in a browser. The [naive script](examples/naive.mjs) built a new transaction on retry. Try the same fault with a script that remembers the original:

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

Omit `--fault` to run all four, or repeat it to select several. Each trial gets fresh accounts. `--rpc` and `--horizon` choose upstream Testnet servers. Algol checks both networks and verifies payments through RPC. See the [trial rules](docs/PLAN.md).

## Test your own app

Replace `node examples/safe.mjs` after `--` with your payout command. Start with `--fault none`, then try `--fault drop-send`. Read the signing key and server addresses from the environment. Send all submissions and lookups through the supplied URLs.

| Variable | What the command receives |
| --- | --- |
| `STELLAR_RPC_URL` | Local RPC proxy URL |
| `STELLAR_HORIZON_URL` | Local Horizon proxy URL |
| `STELLAR_NETWORK_PASSPHRASE` | Testnet passphrase for signing |
| `STELLAR_SECRET` | Throwaway payer's signing key. Never log it. |
| `STELLAR_DESTINATION` | Recipient account |
| `STELLAR_AMOUNT` | Amount in XLM |
| `STATE_DIR` | Empty directory shared with the retry, deleted after the trial |

**Script.** Pay once. Exit `0` for “paid” and nonzero for “failed”. Only a nonzero exit triggers a retry, once, without the fault. `--timeout` limits each run in seconds (default `120`).

**Scheduled job.** The [test command](examples/cron/test.mjs) starts a [server](examples/cron/server.mjs), queues a payment on the first run only, calls `/cron` once and exits `0` only if the server says it paid. This example deliberately requeues an unconfirmed payment and builds a new transaction on the next run:

```sh
node dist/cli.js test --fault drop-send -- node examples/cron/test.mjs
```

To run from another project, run `npm pack` in this clone and install the tarball as a dev dependency in your project. Use `npx algol` there instead of `node dist/cli.js`.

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

Algol returns the highest exit code across trials. Setup errors exit `2`. Add `--json` for machine-readable results on stdout; app output goes to stderr.

## Fix a double payment

1. Before sending, save the signed transaction and its hash against the payout. Record the RPC server and the current ledger.
2. On retry, look up that hash first. If it succeeded, report success and stop. If it failed on the ledger, inspect the failure.
3. If the result is unknown and the transaction hasn't expired, resend **the same signed transaction**. `DUPLICATE` means the server knows it, not that it succeeded. Keep checking the hash.
4. Build a replacement only when you know the old transaction didn't pay and can't still land.

`NOT_FOUND` alone isn't proof. The server may be behind or missing history. Check that the same RPC server has history from before submission through a ledger that closed **after** the transaction's `maxTime`. A `maxTime` of `0` never expires. See [safe.mjs](examples/safe.mjs) and its [payment helper](examples/payment.mjs).

## Scan an address

Scan the payer from the [double payment](#evidence). Specify Testnet explicitly: unlike `test`, `scan` defaults to public Horizon.

```sh
node dist/cli.js scan GCP6VVV6JMACXBYCC2GBDWS2BTFRUBPRZW7VLP4Z2Z5ODJL3AMBR4MQ4 --horizon https://horizon-testnet.stellar.org --limit 1000
```

This scan flagged two 10 XLM payments five seconds apart as `POSSIBLE`. Algol compares successful outgoing payments across transactions. The recipient, asset, amount and memo must match.

- `LIKELY`: a memo that looks like a unique payment reference was reused within 24 hours for the same payout or batch.
- `POSSIBLE`: a non-routine repeat within five minutes, even without a memo.

Compare the hashes with your payout records. History doesn't tell you whether both payments were intended. `--limit` caps the records read, and Horizon may no longer have older history. Use `--json` for all findings. Exit `0` means none found, `1` means review findings, `2` means the scan failed.

## Run it in CI

Save this as `.github/workflows/payout.yml` in this clone. Replace `node examples/safe.mjs` with your command. A double payment fails the job, but you still get the report.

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
      - run: node dist/cli.js test --report report.html -- node examples/safe.mjs
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: payout-report
          path: report.html
```

Schedule a run too. A network upgrade can change what an old SDK can read. On Testnet with no injected fault, a script using `@stellar/stellar-sdk` 13.3.0 paid [once](https://stellar.expert/explorer/testnet/tx/0cbb4e020c225621f79338b031c36f4544bc82aab86c72b6ace86bb308bb3d59), threw an error reading the result and paid [again on retry](https://stellar.expert/explorer/testnet/tx/dbe6bb4bbcc425f106a5cbe7c8a6a5a1124452c88b44f2f5312bf43ca78c8321). With 14.4.0 it paid once. [SDK issue 1861](https://github.com/stellar/js-stellar-sdk/issues/1861) explains the decoding error.

## Limits

- `algol test` runs on Testnet only. It expects one classic XLM payment per command, not other assets or smart contract payments. It retries at most once.
- Only Node.js trusts the proxy's temporary certificate automatically via `NODE_EXTRA_CA_CERTS`. For other runtimes, configure the client to trust that file.
- A pass covers only the scenarios you ran. Even all four are not an audit.

## Evidence

Both examples lost the reply under `drop-send`. Compare the recipients and amounts on Stellar Expert:

| Example | Result | Testnet transactions |
| --- | --- | --- |
| Naive | `DOUBLE_PAID` | [Original](https://stellar.expert/explorer/testnet/tx/18348422743f2f5497ad4804f24105e5e019ce1f0172b0866c069b31475f2d1f) and [retry](https://stellar.expert/explorer/testnet/tx/3f6723e6823b9ba6d4735ba57c5f0fc0645b80aad1819b3d48e19c0c1c151a5c) |
| Safe | `PASS` | [Original only](https://stellar.expert/explorer/testnet/tx/eee3f73515773f4679c3a3a23c0e0bfda99328b9d356e093db69aa27fdc5f291) |

## Development

After `npm ci`, rebuild, run unit tests, then run acceptance tests. The last command needs Testnet and the npm registry.

```sh
npm run build
npm test
node --test --test-concurrency=1 acceptance/*.test.mjs
```

[src](src/) contains the CLI, proxy, ledger checks, reports and scanner. [test](test/) holds unit tests. [acceptance](acceptance/) exercises the CLI and [examples](examples/).

## Related work

- [LedgerDrill](https://github.com/M3264/ledgerdrill) tests payment retries and recovery on Stellar Testnet.
- [soroban-rpc-chaos-kit](https://github.com/yesi3/soroban-rpc-chaos-kit) injects faults into Soroban RPC.
- [OrbitWatch](https://github.com/Kepler-1007/orbitwatch) monitors accounts and reports payment anomalies.

## License

[MIT](LICENSE)
