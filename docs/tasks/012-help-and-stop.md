# 012 Help that helps, and a clean stop

Two rough edges that people meet in their first minutes with Algol.

- `algol --help` prints one line of syntax as an error, exits `2` and does not mention `scan`. `algol scan --help` prints a sentence of Node's about positional arguments.
- Ctrl+C leaves things behind. The trial's temporary folder stays in `.algol` on every system. On Linux and macOS the tested app has its own process group, so it does not get the signal: the payout code keeps running after Algol is gone.

## Help

- `--help` and `-h` on their own say in one line what Algol is, then show the usage line of both commands and mention `--version`. After `test` or `scan` they describe that command: every option in one line of plain words, with its default, and the faults by name. Print to stdout, exit `0`. Lines fit in 100 columns.
- `--version` prints the version from `package.json`.
- Both answer without loading the Stellar SDK. That alone takes about a second.
- Flags after `--` still belong to the tested command.
- A mistake gets one or two lines on stderr and exit `2`: what is wrong, and which `--help` to run. That covers no command, an unknown command, an unknown option, a missing command after `--`, a missing address, and a forgotten `--` as in `algol test node pay.mjs`: say that `--` goes before the command. `algol` with nothing at all shows the general help on stderr.
- After a mistake in `algol test`, `--json` still prints its one object and `--report` still replaces an old report, as today. That now also holds when `--` is missing: until now a `--json` at the end was overlooked then.
- The help text and the options that Algol accepts come from one definition, so that they cannot drift apart.

## A server that cannot be reached

When the first check finds no RPC or no Horizon server at the address, say which of the two it was and which option sets it, in one line: `Could not reach a Stellar RPC server. Check --rpc.` It does not matter whether nothing answers or something else does, such as a website. Until now that was `fetch failed`, `Cannot read properties of undefined` or `Unexpected token '<'`. Leave the address out, it can hold an API key. A server that names another network is still refused as before.

## Stopping

On `SIGINT`, `SIGTERM` and `SIGHUP`, from the first network check to the end of the last trial, one synchronous handler does the following and then ends the process:

1. Kill the tested command with its process tree, the way a timeout does. This comes first: the app must not see a cut connection and act on it.
2. Remove the temporary folder of this trial and leave everything else in `.algol` alone.
3. If there is a report, save it with the trials that finished and say that the test was stopped. With `--json`, print one object, the same as for a setup error, also with the finished trials only.
4. Exit with `128` plus the signal's number: `130`, `143` or `129`.

Nothing else can run once the handler has started, so there is no second run, no next trial and not one more payment, and no other code has to know that a test can be stopped. The network code takes no signal. For the same reason, create the trial's folder and its files synchronously: there must be no moment at which a folder exists that the handler does not know.

- All of this takes less than five seconds, also while Algol waits for Friendbot or the ledger, is between two runs or holds a reply for `crash`.
- The same signal often comes twice within milliseconds, because wrappers pass Ctrl+C on to a command that already got it from the terminal. The second one must not cut the clean-up short.
- Ctrl+C in `algol test --json | tee log` ends `tee` first. A reader that is gone changes neither the clean-up nor the exit code, and prints no stack trace.
- An error while clearing up is reported. The other steps still happen, and the exit code stays that of the signal.
- When the last trial is over there is nothing left to stop: a signal that arrives while Algol prints and saves the result changes nothing.

This holds for signals that the system delivers. Windows delivers Ctrl+C and the closing of the window, but ends a process without warning for anything else. On Linux and macOS the whole process group of the command goes, even if its first process has already exited. A process that moved to another group can survive, as today.

`algol scan` has nothing to clear up and keeps Node's behaviour.

## Rules

- Nothing else changes for the user.
- Do not install handlers that outlive the test.
- Every branch in the stop code earns its place: remove it, and a test fails.
- `npm run check` stays clean.

## Done when

- `npm run check` and `npm test` pass, with offline tests for the moments that Testnet cannot hit on purpose: between two runs, while `crash` holds a reply, while the final result is printed and saved, and an error while clearing up.
- Files that have nothing to do with help or stopping are the same as before this task.
- `node --test acceptance/cli.test.mjs` passes on Testnet, and so does every other file in `acceptance/`.
- The README has one sentence on stopping a test, and the exit codes there are complete.

## Out of scope

Colours, a progress display, shell completion, resuming a stopped test.
