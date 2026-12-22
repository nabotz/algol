# 007 A control trial that fails must not look fine

An app that is simply broken can turn a build green today. Run `algol test --fault none -- node -e "process.exit(1)"`: the verdict is `NOT_PAID` and the exit code is 0. The same happens to an app that cannot reach the proxy at all. Our own acceptance tests asked for this, and they were wrong.

## Change

- `none` is the control. It asks whether the app pays at all when nothing is disturbed. If it ends with `NOT_PAID`, the setup is broken and the other trials prove nothing about retries.
- Keep the verdict `NOT_PAID`, because that is what happened, but exit with 2. The `reason` says that the app did not pay **even without a fault**, and that the setup needs fixing first: the command, the server addresses, the certificate.
- Under every other fault `NOT_PAID` stays as it is, exit code 0 with a warning. Giving up without paying is a safe answer to a broken network.
- The report must not open with "No double payment was seen" when the control did not pay. Its first sentence says that the app never paid, so this run cannot tell. A `DOUBLE_PAID` in another trial still comes first.
- Update the tables in `docs/PLAN.md`. Leave the README alone, another task is rewriting it.

Keep the change small. The exit code depends on both the fault and the verdict now, so put that rule in one place.

## Done when

- `npm run build` and `npm test` pass.
- All acceptance tests pass except `acceptance/package.test.mjs`, if it is there: that one belongs to the other task.
