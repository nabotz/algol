# 005 One page that shows what happened

A verdict in a terminal convinces the person who ran the command. The report must convince the person they show it to: a colleague, a manager, a reviewer who has never heard of Algol.

## Build

```text
algol test --report FILE [other options] -- COMMAND [ARGS...]
```

**Evidence in the JSON.** Add two fields to every trial. Everything that exists now stays as it is.

```json
"events": [
  { "at": "2026-12-22T11:45:20.114Z", "run": 1, "type": "run-started" },
  { "at": "...", "run": 1, "type": "submitted", "api": "horizon", "hash": "87ab..." },
  { "at": "...", "run": 1, "type": "reply-lost", "hash": "87ab..." },
  { "at": "...", "run": 1, "type": "run-ended", "exitCode": 1, "timedOut": false }
],
"payments": [{ "hash": "87ab...", "ledger": 6383254, "at": "2026-12-22T11:45:22Z" }]
```

| Event | Meaning |
|---|---|
| `run-started`, `run-ended` | The command started, or it ended with this exit code |
| `submitted` | The app sent this transaction and Algol passed it on |
| `not-sent` | The app sent this transaction and Algol cut the connection before passing it on |
| `reply-lost` | The transaction was in a ledger, and the app did not get that reply. This includes the 504 that Horizon clients get under `hide-status` |
| `status-hidden` | The app asked about this transaction and was told that it does not exist |

- `events` holds only what Algol saw itself, in the order it happened. `payments` comes from the ledger, with one entry per counted payment. Keep the two apart: the clocks differ, so never sort them together by time.
- `run` is the run that sent the request, even when Algol learns the outcome after that run has ended.
- Both fields are there with and without `--report`.
- The same type, hash and run again is not a new event. Add `count` to the first one (absent when it happened once).

**The page.** One HTML file that opens from a disk or a CI artifact, with nothing else next to it.

- It answers in this order: can this app pay twice, how do we know, what should be fixed. The first screen answers the first question in a plain sentence.
- For each trial, put what the app said next to what the ledger says. That contrast is the whole point of Algol. Write the ledger's side as `2 payments, 20 XLM` (or `1 payment, 10 XLM`, `0 payments, 0 XLM`), and show the trial's `reason`, because it says what to fix. Then show the steps that led to it.
- Every payment links to `https://stellar.expert/explorer/testnet/tx/HASH` and shows its hash in full.
- `UNKNOWN` must look like "not proven", never like a pass. Never let colour alone carry a verdict.
- Write for someone who does not know Stellar. "The payment went through, but the app never got the reply" is better than "`drop-send` hit". Keep the fault and verdict names visible as small labels, because developers search for them.
- Works in light and dark mode, on a phone, and on paper. No scripts, no requests to other servers, no web fonts.
- Mark each trial as `<section data-fault="drop-send" data-verdict="DOUBLE_PAID">`.
- Reports get shared, so leave out the command, its arguments, environment variables and the addresses of the RPC and Horizon servers. Escape every value. Never put a raw exception message on the page, because it can contain an address with an API key. Show Algol's own messages in full. For anything else, name the step that failed and point to the terminal output.
- Say that this ran on Testnet with test money, and when. A finding shows that it can happen, not that it happened to a customer.

**When things go wrong.**

- Check that FILE can be written before contacting any server. If not, exit with 2 and run nothing. Create missing parent folders.
- If Algol stops with an error, still write the report: what was finished, the error, and that the result is incomplete. An old report must never survive a failed run.
- `--report` changes neither the exit code nor what is printed on stdout.

Put the page in `src/report.ts` and keep the changes to other files small: another task is adding a command to `src/cli.ts`.

## Done when

- `npm run build` and `npm test` pass.
- `node --test acceptance/report.test.mjs` passes.
- The existing acceptance tests still pass.
- README shows how to make a report.

## Out of scope

A template engine, a JavaScript framework, charts, a report for `algol scan`, and the CI example.
