# Plan

## What Algol answers

After a network failure or a crash, did this app pay the recipient exactly once, and does the app know it?

The first users are developers who already run payout code on Stellar. New code written by strong AI models often avoids this bug, so existing code is the main target.

## How one trial works

Algol runs one trial per selected fault, in order. The default is all five, including the control.

1. Fund a fresh payer and recipient in parallel with Testnet Friendbot. For an issued asset, fund a fresh issuer alongside them. Retry failed funding requests and wait until RPC can read all the accounts.
2. Prepare the issued asset if needed, then record the payer's sequence number and the current ledger. Start a local HTTPS proxy for RPC and Horizon and arm the fault.
3. Run the command. Exit `0` means "paid"; a nonzero exit means "failed". Normally the command must exit and its output must close. After a deliberate stop under `crash`, wait only for the command to exit: a detached process may still hold its output open. At the deadline, try to stop any remaining processes in the command's tree, even after an earlier attempt. A timeout, unexpected kill or failure to start means `UNKNOWN`.
4. Finish requests still inside the proxy, then disarm the fault. Under `crash`, wait for every accepted submission to reach a ledger. If the command didn't stop or a submission didn't land in time, the trial is `UNKNOWN` regardless of the next run.
5. After a reported failure or deliberate stop, run the same command once more without a fault. This models a retry or a supervisor restarting the app. Never retry after exit `0`, even if it came just as Algol tried to stop the app.
6. Count payments on the ledger. Expect one payment for the whole trial, whether the command ran once or twice.

Each run gets its own `--timeout` (default 120 seconds). The final transaction lookups share a separate budget of the same length. Funding, asset setup and account reads have their own limits. Retry lost ledger reads until their deadline.

The command receives these environment variables:

| Variable | Value |
|---|---|
| `STELLAR_RPC_URL` | The proxy, for RPC |
| `STELLAR_HORIZON_URL` | The proxy, for Horizon |
| `STELLAR_NETWORK_PASSPHRASE` | The network's passphrase |
| `STELLAR_SECRET` | The throwaway payer |
| `STELLAR_DESTINATION` | The throwaway recipient |
| `STELLAR_AMOUNT` | The amount in the selected asset |
| `STELLAR_ASSET_CODE` | `XLM` for native lumens, otherwise the requested code |
| `STELLAR_ASSET_ISSUER` | The trial's issuer account, absent for native XLM |
| `STATE_DIR` | An empty folder that survives between the two runs of one trial |

## Preparing an issued asset

Omitting `--asset` or specifying `XLM` or `native` in any letter case selects native lumens. No issuer or setup transaction is needed.

For any other code, the issuer submits one transaction signed by all three accounts. The payer and recipient each open a trustline, then the issuer pays the payer 10,000 units. If a reply is lost, look up the original hash and resend only the same signed transaction while it can still land. A refusal on retry does not resolve the first attempt. Require `SUCCESS` for that hash and wait for both RPC and Horizon (`history_latest_ledger`) to reach its ledger. If setup fails, expires or cannot be confirmed in time, exit `2` without starting the command.

## Faults

| Name | What happens during the first run |
|---|---|
| `none` | No interruption. This control checks that the app can pay before we draw conclusions about retries |
| `drop-before` | Cut each submission's connection before forwarding it |
| `drop-send` | Forward the submission. After acceptance, wait for the transaction to land, then cut the connection. If the app hangs up first, the reply still counts as lost once the transaction lands |
| `hide-status` | Hide results for submitted hashes with RPC `NOT_FOUND` or Horizon `404`. For a synchronous Horizon submission, return `504` once the transaction lands |
| `crash` | On the first acceptance, stop the command and its process tree immediately, without replying or closing the connection first. If the command has already exited, keep its answer. Count one hit once the command is gone and all accepted transactions have landed |

The fault stays active throughout the first run, including resubmissions. For `drop-send` and `crash`, RPC `PENDING` and `DUPLICATE` count as acceptance. Definite Horizon refusals and RPC replies of `ERROR` or `TRY_AGAIN_LATER` pass through unchanged. The ledger wait per accepted submission is the shorter of 30 seconds and `--timeout`.

## What counts as a payment

One successful `payment` operation from the payer to the recipient for exactly `STELLAR_AMOUNT` of the selected asset. Check the ledger envelope for native XLM or for a match on both code and issuer. Two such operations in one transaction are two payments. Any other transfer to the recipient, even with the right code but a different issuer, makes the verdict `UNKNOWN`.

## Verdicts

Check from top to bottom.

| Verdict | When | Exit code |
|---|---|---|
| `UNKNOWN` | The evidence is incomplete | 2 |
| `DOUBLE_PAID` | More payments than expected | 1 |
| `FALSE_FAILURE` | The right number of payments, but the app still says "failed" | 1 |
| `FALSE_SUCCESS` | The app says "paid", but there are too few payments | 1 |
| `NOT_PAID` | The app says "failed" and did not pay even without a fault (`none`) | 2 |
| `NOT_PAID` | The app says "failed" and did not pay under an injected fault | 0, with a warning |
| `PASS` | Exactly the expected payments, and the app says "paid" | 0 |

If the control ends with `NOT_PAID`, fix the setup first: check the command, asset, server addresses and certificate. The report still leads with any confirmed double payment. Across trials, the highest exit code wins.

The verdict is `UNKNOWN` in at least these cases:

- The payer's final sequence number is not explained by the distinct transactions that the proxy saw and that reached a ledger, failed ones included. Some traffic went around the proxy, or the app used an operation Algol does not support yet, such as `bumpSequence`.
- A fault was armed but never took effect. For `drop-send`, that means no reply was cut after a transaction had landed.
- A transaction is still unresolved when the time limit ends.
- A run did not finish on its own, except for the deliberate stop under `crash`.

Setup errors, such as a refused network, also exit with 2.

## Rules that are easy to get wrong

- `NOT_FOUND` is not proof of failure. It becomes proof only when the same RPC server has history for the whole period, from before the submission to a ledger that closed after the transaction's `maxTime`. A `maxTime` of 0 never expires.
- `DUPLICATE` means the server already knows the transaction. It does not mean the payment succeeded or failed.
- A sequence number is not a counter of requests. Sending the same transaction five times uses one sequence number at most.
- Neither Friendbot funding nor the issuer's setup payment counts toward the payout.
- Count from the ledger, never from the app's output.
- Refuse Mainnet by asking the upstream server for its passphrase, not by trusting a flag.

## Order of work

The proxy supports both RPC and Horizon. Algol verifies trial payments through RPC even when the app uses Horizon. The scanner reads account history from Horizon because RPC does not offer it.

## No code change in the tested app

The Stellar SDK refuses a plain `http://` address unless the app passes `allowHttp`. Algol therefore serves HTTPS with a certificate made for that run, and the command trusts it through `NODE_EXTRA_CA_CERTS`. Checked with unmodified SDK 13.3 and 17.5 clients for both RPC and Horizon. The faults on Horizon are described in [task 002](tasks/002-horizon.md).

Not planned: a dashboard, a database, user accounts, a smart contract, or a new payment SDK.
