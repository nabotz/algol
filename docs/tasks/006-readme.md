# 006 A README that a newcomer can follow, and a package that installs

Someone opens this repository for the first time. After one minute they should know what Algol does and why it matters. After five minutes they should have seen it catch a double payment on their own computer. After fifteen they should have it running against their own app.

## README

Write for a developer who uses Stellar but has never thought about lost replies. Plain English, short sentences, no hype. Every command must work as written, and every output shown must come from a real run. Use this order:

1. **What it is**, in two or three sentences, with the tagline. Then a screenshot of a report (`docs/images/report.png`, light mode, the double payment visible) with useful alt text.
2. **The problem**, told as one concrete story: a payroll app pays someone, the reply gets lost, the app says "failed", someone presses retry, the person is paid twice. Then say why it happens: submitting and learning the result are two steps, and a new transaction is a new payment. Say why normal testing misses it: replies almost always arrive, and the app's own records show one payment. Say who needs this: anything that pays from a server and tries again after an error, such as payroll, payouts, withdrawals, refunds and rewards.
3. **What you get**: `algol test`, `algol test --report`, `algol scan`, one line each on when to use which.
4. **Quick start**: from clone to seeing `DOUBLE_PAID`, then the safe example passing. Show the real terminal output, shortened if needed.
5. **How it works**: a Mermaid sequence diagram of one `drop-send` trial (app, Algol's proxy, Stellar, retry), then the four faults in a table that says which real event each one stands for.
6. **Test your own app**: which variables the command receives, what the exit code means, and what the app must allow (server address and key come from configuration). Give two patterns: a script that pays once, and a server with a scheduled job. The second one points to a small runnable example, see below. Readers have their own project, so show how to get Algol next to it: clone it into `../algol`, run `npm ci --prefix ../algol`, then run `node ../algol/dist/cli.js test ... -- node pay.mjs` from their own folder. Do not suggest installing it from GitHub with npm: npm 12 refuses Git dependencies unless the user allows them.
7. **Read the result**: every verdict, what it means, what to do next, and the exit codes.
8. **Fix a double payment**: the safe order of steps. Save the signed transaction and its hash before sending. On retry, look the hash up first. Still unknown and not expired: send the same transaction again. Only build a new one when the old one can no longer land. Say why `NOT_FOUND` alone is not proof. Link to `examples/safe.mjs`.
9. **Scan an address**: an example with Testnet data and its real output, shortened, then the two levels, and what a finding does not prove.
10. **Run it in CI**: a copyable GitHub Actions job **for the reader's own repository**, not for a clone of this one. It fails on a double payment and keeps the report as an artifact, also when the job fails. Use the same commands as in part 6, one per `run:` step, with `node pay.mjs` as the payout command. Mention that a scheduled run is useful too: a network upgrade can change what an old SDK is able to read. We saw this on Testnet with a small script and no fault at all. With `@stellar/stellar-sdk` 13.3.0 the payment landed, reading the result threw an error, and the retry paid again ([first](https://stellar.expert/explorer/testnet/tx/0cbb4e020c225621f79338b031c36f4544bc82aab86c72b6ace86bb308bb3d59), [second](https://stellar.expert/explorer/testnet/tx/dbe6bb4bbcc425f106a5cbe7c8a6a5a1124452c88b44f2f5312bf43ca78c8321)). With 14.4.0 it paid once. The SDK's own [issue 1861](https://github.com/stellar/js-stellar-sdk/issues/1861) describes the cause. State this as a fact about versions, not as blame.
11. **Limits**, honestly: `algol test` runs on Testnet only. It counts classic XLM payments, not other assets and not smart contract payments. It expects one payment per command and reruns it once. Only Node.js trusts the temporary certificate by itself. A pass covers these four faults, it is not an audit.
12. **Evidence**: a small table with Testnet links from your own runs of the examples, so a reader can check a double payment without running anything. [Testnet is reset](https://developers.stellar.org/docs/networks#testnet-and-futurenet-data-reset) a few times a year, so say that these links, and the address in the scan example, stop working then.
13. **Development**: build, unit tests, acceptance tests, how the repository is organised. Then related work and licence.

Use tables and short lists where they help, and link to `docs/PLAN.md` instead of repeating it. If something is not proven, do not write it. Do not claim to be first or only. Do not mention that Algol was tried on somebody else's app.

## Example for a server with a scheduled job

Many payout apps are not scripts. They have a queue, and a cron job calls an endpoint. Add `examples/cron/` with a tiny server (one queued payment, one `/cron` endpoint that puts a failed payment back in the queue and builds a new transaction next time) and a `test.mjs` that Algol runs: start the server, queue one payment on the first run only, call `/cron` once, exit 0 only if the server says it was paid. No framework and no database, a JSON file in `STATE_DIR` is enough.

## Package

- `npm pack` contains only what a user needs: `dist`, the README, the licence and `package.json`. Installing the tarball gives a working `algol` command.
- `npm ci` also builds, so a fresh clone and an install from Git both work without a separate step.
- `examples/safe.mjs` is the pattern that readers will copy. Make it stand on its own, without imports from `dist/`.
- Keep `"private": true`. Publishing is a decision for later.

## CI of this repository

`.github/workflows/ci.yml`: build, unit tests and the offline scan tests on Linux, Windows and macOS for every pull request and every push to `main`, with Node 22.12 on Linux and Node 24 elsewhere. The Testnet acceptance tests run on Linux for pushes to `main` and by hand. Give jobs a time limit and read-only permissions.

## Done when

- `npm run build`, `npm test` and `node --test acceptance/package.test.mjs` pass.
- The existing acceptance tests still pass.
- You followed your own quick start in a fresh clone in a temporary folder inside this worktree, and it worked as written.
- The CI run of your pull request is green on all three systems.

## Out of scope

New faults, other assets, a website, a published npm package, badges other than the CI badge.
