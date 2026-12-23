# 011 Code that a stranger can follow

All 114 acceptance tests pass, but the code asks too much of its reader. One function of more than a hundred lines in `proxy.ts` decides what every fault does. `cli.ts` reads options, runs trials and writes results in one script. Answers from Stellar are used without checking their shape. And except for `crash`, nobody can check a fault without Testnet.

`npm run check` now fails on `src/` for these reasons. It has to pass, but it is the floor, not the goal. The goal is that somebody who opens `src/` for the first time finds their way without help.

## What to build

1. **Offline tests for the faults, before anything else changes.** Test what the table in [the plan](../PLAN.md#faults) promises for `none`, `drop-before`, `drop-send` and `hide-status`, against a fake upstream like the one in `test/crash.test.mjs`. Cover RPC and both ways to submit through Horizon. Include the cases that are easy to get wrong:
   - A refusal of a forwarded submission passes through unchanged and is not a hit. An ambiguous answer is not a refusal: Horizon's `504`, an unreadable `400`, or a transaction that failed on the ledger.
   - A `FAILED` receipt counts as landed. When the wait ends without a receipt, or the transaction expires, `drop-send` and `hide-status` return the reply they held, without a hit.
   - Acceptance, or a submission whose upstream reply got lost, followed by a refusal of the same hash: the ledger lookup must still happen, also after the fault is disarmed.
   - The same hash accepted twice under `drop-send`: two hits, one payment. Under `crash`: one stop and one wait for the ledger, and neither connection is answered or cut when the fault is disarmed.
   - Run 1 ends while submissions A and B are held, then B lands before A. The events read `submitted` A and B, `run-ended`, `reply-lost` B and A, then `run-started` for run 2. The payments keep the order A, B. A request that arrives while the fault is being disarmed still meets it and delays the second run.
   - A lookup over Horizon that was sent in run 1 and answered in run 2 is still hidden and counts for run 1, and nobody waits for it. Over RPC the hash is looked up when the reply arrives, so a submission during the lookup counts. A real `404` or `NOT_FOUND` is not a hit, and neither is a lookup of a hash that the app never submitted.
   - A transaction that landed while the command ran out of time under `crash`: no hit, and the message about the command that did not stop. Closing the proxy does not change that.
   - Repeated events: one entry per run, type and hash, with the first time, API and position, and a count.
   - Requests that have nothing to do with a payment, including a stream that stays open.

   Commit them first. They pass against the code as it is now and, unchanged, against the code you end up with. If they need internals whose shape will change, reach those through one helper file, and change only that file later.
2. **One place that says what each fault does.** A reader can hold it next to the table in the plan. The proxy only moves requests and replies, and asks the fault what to do: before it forwards a submission, after Stellar accepted one, when the app asks for a result and when that answer arrives, and once at the end, after everything still open has finished. `crash` can only decide there whether it took effect.
3. **A thin `cli.ts`.** It picks the command, prints and sets the exit code. One trial from funding to verdict is a module of its own, and so is a whole test from the network check to the last trial. Today the options are parsed a second time after an error, only to find `--report`. Find a simpler way to keep what that is for: invalid options must still replace an old report, and flags after `--` belong to the command.
4. **The scanner in three parts**: reading the history, finding repeats, printing.
5. **Nothing from outside is trusted because of its type.** JSON that `src/` decodes itself is `unknown` until a small function has checked the fields that Algol uses. What the Stellar SDK decoded keeps its types, and a payload that Algol only passes on is not inspected. Input that is broken today keeps its outcome: the same verdict, message and exit code.
6. **Examples that show their one difference.** `safe.mjs` and `late.mjs` have most of their lines in common. Move what they share into `payment.mjs`, so that a reader who compares the two sees when each of them saves, and what follows from that. Their messages differ for a reason: keep who prints what, and when. Both still work in another project next to `payment.mjs` alone.
7. **"Development" in the README**: `npm run check`, `npm test` and `npm run test:testnet`, then a short map of `src/` that says where to start reading. Put a CI badge under the title.

## Rules

- Nothing changes for the user: the same text, JSON, report and exit codes, and the same deadlines, polling, retries and requests in parallel. If you find a bug, describe it in the pull request and leave it as it is.
- `eslint.config.mjs`, `tsconfig.json`, `.prettierrc.json` and the CI workflow are part of the acceptance. Do not change them. If a rule makes some code worse, say where in the pull request.
- More functions is not the goal. Each one needs a name that says what it does, and must make sense without reading its caller. No classes for their own sake, no new dependency, no abstraction with one user that hides more than it explains.
- Comments say why. Keep the ones that explain a race or a rule of Stellar, next to the code they are about.
- Small commits: the tests, then one change at a time. Keep a pure move apart from an edit.

## Done when

- `npm test` passes on every commit, and `npm run check` on every commit from the first clean one onward.
- The new fault tests pass on the commit that adds them and, unchanged, at the end.
- Every file in `acceptance/` passes on Testnet.

## Out of scope

New faults, options or output. `--help` and stopping with Ctrl+C come in task 012.
