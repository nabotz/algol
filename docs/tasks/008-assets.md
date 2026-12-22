# 008 Test payouts in USDC and other assets

Many payout apps send a stablecoin, not XLM. Today `algol test` counts XLM only, so those apps cannot be tested at all.

```text
algol test --asset USDC -- node pay.mjs
```

## The option

- `--asset CODE`, 1 to 12 letters and digits, default `XLM`. `XLM` means the native asset, and so do `xlm` and `native`, which people type as well. Any other code is a test token that Algol issues for one trial. Refuse an invalid code before any network request, like other invalid options.
- The command receives `STELLAR_ASSET_CODE`. It also receives `STELLAR_ASSET_ISSUER`, but only when the asset is not XLM: an issuer inherited from the user's own environment must not reach an app that should pay XLM.
- The token is not Circle's USDC, whose Testnet version comes from a faucet for humans. So the app has to take the issuer from its configuration. Say that in the README.

## Preparing a trial

1. Fund the payer, the recipient and an issuer with Friendbot, in parallel. Wait until the RPC server can read all three.
2. Send one transaction with the issuer as its source account, signed by all three: the payer and the recipient each trust the asset, then the issuer pays the payer 10,000 units. That is enough for many payments, because a second payment that fails for lack of funds would hide the bug.
3. Do what we ask of others. Keep the signed transaction, look up its hash when a reply gets lost, and send the same one again as long as it can still land. Never build a second one. Only `SUCCESS` for that hash is good enough. A resend that is refused, for example with `tx_bad_seq`, says nothing about the first attempt, so keep looking the hash up.
4. Go on when both the RPC server and the Horizon server (`history_latest_ledger`) have reached the ledger of that transaction, because many apps read their balance first. Then record the payer's sequence number and the ledger, as today.
5. Every wait has a limit, and one failed request does not end it: ask again until the limit. The same goes for reading the ledger after the run. These questions change nothing, and a verdict should not depend on a single lost reply. If the transaction fails in a ledger, expires or stays unknown, it is a setup error: exit code 2, a message that says the test asset could not be prepared, and the command never runs.

A trial in XLM stays as fast as it is: no issuer and no extra transaction.

## Counting

- A payment counts when it is a `payment` operation from the payer to the recipient, for exactly `STELLAR_AMOUNT` of exactly this asset. The issuer matters as much as the code.
- Any other transfer to the recipient still makes the verdict `UNKNOWN`. The reason names what was expected, written like `10.0000000 USDC`, and says to use `STELLAR_ASSET_ISSUER` if the asset is not XLM.
- An app with a fixed issuer usually cannot pay at all, so its control ends with `NOT_PAID`. The reason of a control that did not pay should therefore mention the asset as well.
- Every trial in `--json` has an `asset`: `"XLM"` or `"CODE:ISSUER"`, the format that `scan --json` uses.

## Showing

- The report uses the code wherever it says XLM today. It does not show the issuer.
- `examples/payment.mjs` pays the asset it is asked to pay, so every example works with `--asset USDC` as well.
- README: the option, both variables, the two lines of code that turn them into an SDK `Asset`, and the changed limit. `docs/PLAN.md`: the variables, the setup and what counts as a payment.

## Done when

- `npm run build` and `npm test` pass. Add offline tests for what Testnet cannot show:
  - a correct payment next to one with the right code and the wrong issuer is `UNKNOWN`, not one payment
  - a setup transaction whose first reply gets lost still succeeds, with the same signed envelope in every attempt
  - a setup transaction that fails in a ledger is a setup error
- `node --test acceptance/asset.test.mjs` passes on Testnet, and so do the other acceptance tests.

## Out of scope

Circle's USDC, path payments, claimable balances, smart contract transfers, assets that need the issuer's approval, and more than one asset in one run.
