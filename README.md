# Algol

**It looked like one payment. The ledger saw two.**

Algol is a crash test for Stellar payment code. It cuts the network right after a payment lands, lets your app do whatever it does next, and then asks the ledger how many times the recipient was really paid.

The name comes from Algol, the "Demon Star": to the naked eye it is one star, but it is more than one.

> **Status: work in progress.** `algol test` runs on Stellar Testnet only.

## The problem

Submitting a transaction and learning its result are two separate steps. If the reply is lost in between, the app only knows that something went wrong. Many apps report "failed" at that point. If someone presses retry, the app may build a second, equally valid transaction.

## Try it on Testnet

With Node 22.12 or later:

```sh
npm ci
npm run build
node dist/cli.js test --fault drop-send --json -- node examples/naive.mjs
node dist/cli.js test --fault drop-send --json -- node examples/safe.mjs
```

The first example builds a new payment on retry. The second saves the signed transaction and checks its hash first. Each trial creates two new accounts with Friendbot. No wallet or keys are needed.

Replace `node examples/safe.mjs` with your own command using the [trial environment and exit codes](docs/PLAN.md). Omit `--fault` to run all four trials, or repeat it to select several. `--timeout` limits each run in seconds (default 120).

Add `--report FILE` to save a standalone HTML report. Open it in a browser to compare what the app said with the payments on Testnet. You can use `--json` at the same time.

```sh
node dist/cli.js test --report .algol/report.html --fault drop-send -- node examples/naive.mjs
```

Use `STELLAR_RPC_URL` for `new rpc.Server(...)` and `STELLAR_HORIZON_URL` for `new Horizon.Server(...)`. Both point to local HTTPS listeners. Node.js trusts the temporary certificate through `NODE_EXTRA_CA_CERTS` alongside any certificates you already configured. No `allowHttp` or system trust changes are needed.

`--rpc` and `--horizon` select the upstream Testnet servers (defaults: `https://soroban-testnet.stellar.org` and `https://horizon-testnet.stellar.org`). Algol checks both networks before funding accounts. It verifies payments through RPC, even when the app submits through Horizon or uses both APIs.

## Scan outgoing payments

`algol scan ADDRESS [--horizon URL] [--limit N] [--json]` reads Horizon without keys or a proxy. It defaults to public Horizon and the newest 1,000 payment records. For a Testnet trial, use the payer address with `--horizon https://horizon-testnet.stellar.org`.

Compare the listed transaction hashes with your payout records. `LIKELY` flags repeats with a payment reference within 24 hours; `POSSIBLE` flags non-routine repeats within five minutes. Neither proves a mistake: history cannot tell you whether both payments were intended. Only successful outgoing `payment` operations are compared. Horizon retains limited history, and when the limit leaves older records unread, Algol omits the oldest transaction it read because the batch may be partial.

More than five `POSSIBLE` findings set `noisy` to `true`; the text shows every `LIKELY` finding and up to ten of the newest `POSSIBLE` findings, while `--json` includes them all.

Exit codes: `0` no findings, `1` findings to review, `2` could not scan.

## Related work

- [LedgerDrill](https://github.com/M3264/ledgerdrill) demonstrates lost confirmations on Horizon with reference clients and offers a proxy for your own client.
- [soroban-rpc-chaos-kit](https://github.com/yesi3/soroban-rpc-chaos-kit) injects protocol-aware faults into Soroban RPC clients.
- [OrbitWatch](https://github.com/Kepler-1007/orbitwatch) monitors Stellar accounts and reports duplicates.

## License

[MIT](LICENSE)
