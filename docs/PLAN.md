# Plan

## What Algol answers

After a network failure or a crash, did this app pay the recipient exactly once, and does the app know it?

The first users are developers who already run payout code on Stellar. New code written by strong AI models often avoids this bug, so existing code is the main target.

## How one trial works

1. Fund a fresh payer and recipient in parallel with Testnet Friendbot. For `--asset CODE` other than `XLM`, fund a fresh issuer alongside them. Retry failed funding requests and wait until RPC can read all the accounts. For an issued asset, prepare it as described below. Only then record the payer's sequence number and the current ledger.
2. Start a local proxy in front of Stellar RPC and arm one fault.
3. Run the user's command. Exit code 0 means the app says "paid". A nonzero exit code means the app says "failed". A run that hangs past its time limit, is killed unexpectedly or cannot start says nothing at all: stop its whole process tree and report `UNKNOWN`. Normally the command must exit and its output must close. After Algol deliberately stops it under `crash`, wait only for the command to exit: a detached process may still hold its output open.
4. Let requests that are still inside the proxy finish, then disarm the fault. Under `crash`, wait for every accepted submission to reach a ledger, with the same limit as `drop-send`. If the command didn't stop or a submission didn't land in time, the trial is `UNKNOWN` regardless of the next run.
5. If the app said "failed" or Algol stopped it under `crash`, run the same command once more without a fault. This stands for a person pressing retry, a queue, a cron job or a supervisor restarting the app. If the app said "paid", even just as Algol tried to stop it, do not run it again: a second payment would be our fault, not the app's.
6. Count the payments on the ledger and give a verdict.

The command receives these environment variables:

| Variable | Value |
|---|---|
| `STELLAR_RPC_URL` | The proxy, for RPC |
| `STELLAR_HORIZON_URL` | The proxy, for Horizon |
| `STELLAR_NETWORK_PASSPHRASE` | The network's passphrase |
| `STELLAR_SECRET` | The throwaway payer |
| `STELLAR_DESTINATION` | The throwaway recipient |
| `STELLAR_AMOUNT` | The amount in the selected asset |
| `STELLAR_ASSET_CODE` | The requested code, default `XLM` |
| `STELLAR_ASSET_ISSUER` | The trial's issuer account, absent for native XLM |
| `STATE_DIR` | An empty folder that survives between the two runs of one trial |

## Preparing an issued asset

The issuer submits one transaction signed by all three accounts. The payer and recipient each open a trustline, then the issuer pays the payer 10,000 units. If a reply is lost, look up the original hash and resend only the same signed transaction while it can still land. A refusal on retry does not resolve the first attempt. Require `SUCCESS` for that hash and wait for both RPC and Horizon (`history_latest_ledger`) to reach its ledger. If setup fails, expires or cannot be confirmed in time, exit `2` without starting the command. Native XLM needs no issuer or setup transaction.

## Faults

| Name | What happens during the first run |
|---|---|
| `none` | No interruption. This control checks that the app can pay before we draw conclusions about retries |
| `drop-before` | Every `sendTransaction` connection is cut before it is forwarded |
| `drop-send` | `sendTransaction` is forwarded. If the server answers `PENDING` or `DUPLICATE`, the proxy waits until the transaction is in a ledger, then cuts the connection. `ERROR` and `TRY_AGAIN_LATER` pass through unchanged. The wait has a limit. If the app stops waiting first, its reply is lost just the same, so that counts as the fault taking effect once the transaction has landed |
| `hide-status` | `sendTransaction` works, but `getTransaction` answers `NOT_FOUND` for every hash seen in this trial |
| `crash` | Forward submissions over RPC or Horizon as for `drop-send`. On the first acceptance, stop the command and its process tree immediately, without replying or closing the connection first. Refusals pass through. If the command has already exited, keep its answer. Count one hit once the command is gone and all accepted transactions have landed |

A fault stays active for the whole first run, not for a single request, because many apps resend a few times before they give up.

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
- Count payment operations, not transactions. One transaction can hold many payments.
- Funding the accounts is not a payment.
- Count from the ledger, never from the app's output.
- Refuse Mainnet by asking the upstream server for its passphrase, not by trusting a flag.

## Order of work

RPC comes first, because Horizon is close to its end of life. A Horizon proxy follows only if the second gate needs it. The scanner needs account history, which RPC does not offer, so its data source stays behind a small interface.

## No code change in the tested app

The Stellar SDK refuses a plain `http://` address unless the app passes `allowHttp`. Algol therefore serves HTTPS with a certificate made for that run, and the command trusts it through `NODE_EXTRA_CA_CERTS`. Checked with unmodified SDK 13.3 and 17.5 clients for both RPC and Horizon. The faults on Horizon are described in [task 002](tasks/002-horizon.md).

Not planned: a dashboard, a database, user accounts, a smart contract, or a new payment SDK.
