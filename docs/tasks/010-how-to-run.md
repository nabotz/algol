# 010 How to run it, and an app that saves too late

The hackathon asks every project for a section called "How to run" with the setup steps, the environment variables and the one command that starts the demo. Ours is called "Quick start" and does not say that you need no variables.

The README also says that an app can pass `drop-send` and still pay twice after a crash. The only app that shows this is a test fixture, so a reader has to take our word for it.

## What to build

1. **`examples/late.mjs`**, a payout script with the same care as `safe.mjs` and one mistake: it saves the signed transaction in its error handler, not before sending. It passes every fault that still lets the handler run, and pays twice under `crash`. It builds on `payment.mjs`, works with `--asset`, and is as short and readable as the other examples. One comment at the top says what is wrong with it.
2. **"How to run" in the README**, instead of "Quick start". In this order: what you need, the setup commands, that you need no environment variables or keys, then the demo as one command in a block of its own, the output to expect and the report to open. The safe example follows. Update every link to the old name.
3. **The late example in the README**, where it explains why passing `drop-send` is not enough: one command that runs `drop-send` and `crash`, and its output.
4. **Evidence**: one row for the late example paying test USDC under `crash`, with the two transactions from your own Testnet run.
5. **One sentence in "The problem"** that careful teams hit this too, with a link: the Stellar Disbursement Platform fixed a case of it in September 2026, in [pull request 1208](https://github.com/stellar/stellar-disbursement-platform-backend/pull/1208). Say that it is fixed, and do not say that it cost anybody money: the pull request does not mention an incident.
6. **CI**: the Testnet job no longer waits for the offline jobs. GitHub sometimes has no macOS machine for a while. Then that job is cancelled and the Testnet job is skipped, although nothing failed.

## Rules

- Do not make the README longer than it is now, apart from the late example and the sentence in 5. Cut something that says the same thing twice instead.
- Every command that is followed by its output must really print those verdicts.
- The README still says who Algol is for, near the top.

## Done when

- `npm run build` and `npm test` pass.
- `node --test acceptance/package.test.mjs` passes on Testnet.
- You followed "How to run" as written in a fresh clone in a temporary folder inside this worktree, and it worked.

## Out of scope

New faults, new options, and changes in `src/`.
