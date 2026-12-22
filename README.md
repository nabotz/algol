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

Replace `node examples/safe.mjs` with your own command using the [trial environment and exit codes](docs/PLAN.md). Omit `--fault` to run all four trials, or repeat it to select several. `--timeout` limits each run in seconds (default 120). `--rpc` selects the upstream Testnet RPC. The local proxy uses HTTP, so Stellar SDK clients need `allowHttp: true`.

## Related work

- [LedgerDrill](https://github.com/M3264/ledgerdrill) demonstrates lost confirmations on Horizon with reference clients and offers a proxy for your own client.
- [soroban-rpc-chaos-kit](https://github.com/yesi3/soroban-rpc-chaos-kit) injects protocol-aware faults into Soroban RPC clients.
- [OrbitWatch](https://github.com/Kepler-1007/orbitwatch) monitors Stellar accounts and reports duplicates.

## License

[MIT](LICENSE)
