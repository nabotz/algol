# Task 001: prove the core idea on Testnet

Build the smallest version of `algol test` that passes `acceptance/gate.test.mjs`. If this cannot be shown clearly, the project stops here.

## Deliver

1. `package.json` with the scripts `build` and `test`, and a `bin` entry `algol` that points to `dist/cli.js`. Node 22.12 or later, TypeScript, `@stellar/stellar-sdk` 17.
2. The command:

   ```text
   algol test [--fault NAME] [--rpc URL] [--timeout SECONDS] [--json] -- COMMAND [ARGS...]
   ```

   `--fault` can be repeated. Without it, all four faults run. `--rpc` defaults to `https://soroban-testnet.stellar.org`. `--timeout` limits each run and defaults to 120. The command inherits the environment, plus the variables listed in the plan.
3. `examples/naive.mjs`: builds, sends and polls for at most `POLL_SECONDS` (default 10), then exits with 1 if it has no confirmation. It remembers nothing between runs.
4. `examples/safe.mjs`: saves the signed transaction in `STATE_DIR` before sending. When it runs again, it looks up the saved hash first. It resends the same transaction while that one can still land, treats `DUPLICATE` as "keep looking it up", and builds a new one only when the plan's rule for `NOT_FOUND` proves that the old one never landed. It polls for at most `POLL_SECONDS` (default 60) and then exits with 1.
5. Unit tests for the verdict table. They must not need a network.

## Output of `--json`

Print one JSON object on stdout and nothing else there. The app's own output goes to stderr.

```json
{
  "version": 1,
  "network": "Test SDF Network ; September 2015",
  "trials": [
    {
      "fault": "drop-send",
      "verdict": "DOUBLE_PAID",
      "expected": 1,
      "paid": 2,
      "payer": "G...",
      "recipient": "G...",
      "amount": "10.0000000",
      "finalLedger": 6381854,
      "faultHits": 1,
      "runs": [
        { "exitCode": 1, "timedOut": false },
        { "exitCode": 0, "timedOut": false }
      ],
      "txHashes": ["...", "..."],
      "reason": "One sentence a developer can act on"
    }
  ]
}
```

`txHashes` has one entry per payment, so two payments in one transaction list the same hash twice. `finalLedger` is the last ledger that Algol checked. `faultHits` counts the replies that the fault changed or cut. `exitCode` is `null` for a run that did not finish on its own. The process exits with the highest exit code of all trials.

## Done when

- `npm ci`, `npm run build`, `npm test` and `node --test acceptance/gate.test.mjs` all pass from a fresh clone.
- The pull request lists the Testnet hashes of one `DOUBLE_PAID` trial and one `PASS` trial under the same fault.

## Out of scope

Horizon, the scanner, an HTML report, Docker, a GitHub Action, and publishing to npm.
