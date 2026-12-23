# Rules for agents working in this repository

To build Algol and see it work, follow [How to run](README.md#how-to-run).

- Read [docs/PLAN.md](docs/PLAN.md) and your task file in `docs/tasks/` before writing code.
- Never edit anything in `acceptance/`. If a test there looks wrong, stop and say why.
- Run `npm run check` and `npm test` before you push. Never weaken `eslint.config.mjs` or `tsconfig.json` to make code pass.
- One task, one branch, one small pull request. Never push to `main` and never merge.
- Work only inside this repository's folder.
- Testnet or a local network only. Never Mainnet.
- Never print, log or commit a secret key, even a throwaway one.
- Do not copy code from repositories without a license. LedgerDrill has none.
- Do not name a third-party project as buggy in code, docs, commits or pull requests. The one exception is a problem that its own maintainers have published together with the fix.
- Report results as they are. If something failed or was skipped, say so.
