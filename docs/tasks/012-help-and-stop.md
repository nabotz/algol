# 012 Help that helps, and a clean stop

Two rough edges that people meet in their first minutes with Algol.

- `algol --help` prints one line of syntax as an error, exits `2` and does not mention `scan`. `algol scan --help` prints a sentence of Node's about positional arguments.
- Ctrl+C leaves things behind. The trial's temporary folder stays in `.algol` on every system. On Linux and macOS the tested app has its own process group, so it does not get the signal: the payout code keeps running after Algol is gone.

## Help

- `--help` and `-h` on their own list both commands. After `test` or `scan` they describe that command: every option in one line of plain words, with its default, and the faults by name. Print to stdout, exit `0`. Lines fit in 100 columns.
- `--version` prints the version from `package.json`.
- Both answer without loading the Stellar SDK. That alone takes about a second.
- Flags after `--` still belong to the tested command.
- A mistake gets one or two lines on stderr and exit `2`: what is wrong, and which `--help` to run. That covers no command, an unknown command, an unknown option, a missing command after `--` and a missing address. `algol` with nothing at all shows the general help on stderr.
- After a mistake in `algol test`, `--json` still prints its one object and `--report` still replaces an old report, as today. That now also holds when `--` is missing: until now a `--json` at the end was overlooked then.
- The help text and the options that Algol accepts come from one definition, so that they cannot drift apart.

## Stopping

On `SIGINT`, `SIGTERM` and `SIGHUP`, from the first network check to the end of the last trial:

1. Stop the tested command with its process tree, the way a timeout does. Do this first, while the proxy still holds what it holds: the app must not see a cut connection and act on it.
2. Start nothing new. No second run, no next trial, no waiting for a receipt. A stopped test must not cause one more payment.
3. Remove the temporary folder of this trial and leave everything else in `.algol` alone.
4. If there is a report, save it with the trials that finished and say that the test was stopped. With `--json`, print one object, the same as for a setup error, also with the finished trials only.
5. Exit with `128` plus the signal's number: `130`, `143` or `129`.

All of this takes less than five seconds, also while Algol waits for Friendbot or the ledger, creates its folder, is between two runs or holds a reply for `crash`. A second signal ends Algol at once. When the last trial is over there is nothing left to stop: a signal that arrives while Algol prints and saves the result changes nothing.

This holds for signals that the system delivers. Windows delivers Ctrl+C and the closing of the window, but ends a process without warning for anything else. On Linux and macOS the whole process group of the command goes, even if its first process has already exited. A process that moved to another group can survive, as today.

`algol scan` has nothing to clear up and keeps Node's behaviour.

## Rules

- Nothing else changes for the user.
- Do not install handlers that outlive the test, and do not let them hide a failure: an error while clearing up is reported, and the exit code stays that of the signal.
- `npm run check` stays clean.

## Done when

- `npm run check` and `npm test` pass, with offline tests for the moments that Testnet cannot hit on purpose: between two runs, while `crash` holds a reply, while the folder is created, and an error while clearing up.
- `node --test acceptance/cli.test.mjs` passes on Testnet, and so does every other file in `acceptance/`.
- The README has one sentence on stopping a test, and the exit codes there are complete.

## Out of scope

Colours, a progress display, shell completion, resuming a stopped test.
