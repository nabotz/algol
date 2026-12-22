# 009 The app dies right after it paid

A deploy, an out-of-memory kill or a power cut can stop an app between sending a payment and writing it down. Every fault we have today still lets the app run its error handler. A killed app runs nothing. An app that saves the transaction hash in its `catch` block therefore passes `drop-send` and still pays twice after a restart.

## The fault

`crash`, the fifth fault. It runs by default like the others.

1. During the first run, forward every submission as usual, through RPC or Horizon. Refusals pass through unchanged and the app goes on.
2. As soon as the server accepts a submission, by the same rule as `drop-send`, stop the command and everything it started. Do not wait for the ledger first: a real crash does not wait either, and the app could give up in the meantime. No reply reaches the app, not even an error, and its connection stays open until it is gone.
3. Wait until every submission that was accepted in this run is in a ledger, with the same limit as `drop-send`.
4. Run the command again without a fault. This stands for the supervisor, the container or the cron job that starts the app again. A run that Algol stopped is always followed by a second one.

## Rules

- The first accepted submission is the trigger. There is one kill, one `app-killed` event and one hit in a trial, also when several submissions are accepted at the same moment. All of them still count on the ledger.
- A run counts as killed if the command was still running when Algol stopped it. Such a run is `{ "exitCode": null, "timedOut": false, "killed": true }` in `--json`. Other runs keep their two fields. On Windows a stopped process shows an ordinary exit code, and a wrapper may notice that its child is gone, so ignore the code that follows a kill. The one exception is 0. Then the app had already said "paid", and starting it again would be our fault, not the app's: keep the 0 and do not run it again.
- The command may end by itself before Algol can stop it, for example because it does not wait for the reply. Then nobody is left who could lose the reply, so the fault took effect all the same. Keep the app's own exit code and decide about the second run as usual.
- The fault has taken effect when the transaction is in a ledger and the command is gone. If one of the two does not happen in time, the trial is `UNKNOWN`, whatever the second run does, and the reason says what was missing.
- After a kill, wait for the command itself, not for its output to close. A process that detached itself may survive and keep the output open. A run that Algol did not stop keeps today's rule.
- A killed first run does not make the trial `UNKNOWN`. A second run that does not finish on its own does, as today.
- The other verdicts stay as they are. Only the advice for `DOUBLE_PAID` differs: save the signed transaction **before** sending it, and reuse it after a restart.

## Showing

- One new event, `app-killed` with the `hash`, at the moment Algol stops the app. It comes after `submitted` and before `run-ended`.
- The report tells the story in plain words: the app was stopped right after Stellar accepted the payment, gave no answer, and was started again.
- README: the fault in the table with the real events it stands for, why passing `drop-send` is not enough, and every place that says there are four faults. `docs/PLAN.md`: the fault and the steps of a trial.

## Done when

- `npm run build` and `npm test` pass. Add offline tests, with a fake upstream, for what Testnet cannot show reliably:
  - the command is gone before the transaction is in a ledger, and the second run starts only after that
  - the command ends by itself before the reply arrives, once with 0 and once with another code
  - two submissions are accepted at the same moment
  - an accepted transaction never reaches a ledger
- `node --test acceptance/crash.test.mjs` passes on Testnet, and so do the other acceptance tests.
- It works on Windows and on Linux. The CI of your pull request runs your offline tests on both.
- It works together with `--asset` from task 008.
- A busy computer does not change the result. Stopping a process tree on Windows takes a third of a second on a quiet one.

## Out of scope

Crashes at other moments, more than one crash in a trial, restarting containers, and stopping servers that the command did not start itself.
