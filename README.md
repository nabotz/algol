# Algol

**It looked like one payment. The ledger saw two.**

Algol is a crash test for Stellar payment code. It cuts the network right after a payment lands, lets your app do whatever it does next, and then asks the ledger how many times the recipient was really paid.

The name comes from Algol, the "Demon Star": to the naked eye it is one star, but it is more than one.

> **Status: work in progress.** Nothing below works yet. See [docs/STATUS.md](docs/STATUS.md).

## The problem

Submitting a transaction and learning its result are two separate steps. If the reply is lost in between, the app only knows that something went wrong. Many apps report "failed" at that point. If someone presses retry, the app may build a second, equally valid transaction.

## Planned usage

```sh
algol test -- node pay.js     # crash-test your own payment script on Testnet
algol scan G...               # look for payouts that already happened twice
```

## Related work

- [LedgerDrill](https://github.com/M3264/ledgerdrill) demonstrates lost confirmations on Horizon with reference clients and offers a proxy for your own client.
- [soroban-rpc-chaos-kit](https://github.com/yesi3/soroban-rpc-chaos-kit) injects protocol-aware faults into Soroban RPC clients.
- [OrbitWatch](https://github.com/Kepler-1007/orbitwatch) monitors Stellar accounts and reports duplicates.

## License

[MIT](LICENSE)
