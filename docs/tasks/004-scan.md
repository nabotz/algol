# 004 Scan an address for payouts that may have happened twice

`algol test` checks code. `algol scan` checks history: it reads the payments that one account has sent and points at pairs that look like a retry. It cannot know why a payment was sent, so it never says that something *is* a double payment.

## Build

```text
algol scan ADDRESS [--horizon URL] [--limit N] [--json]
```

- Read only. No keys, no funding, no proxy. `--horizon` defaults to `https://horizon.stellar.org`, so this command does work on the public network. `--limit` is the number of payment records to read, newest first, default 1000. The limit can cut through a transaction with many payments. When older records were left unread, leave the oldest transaction out, because it may be incomplete.
- Put the code in `src/scan.ts` and keep fetching apart from judging. In `src/cli.ts` add only the smallest possible dispatch, because another task is changing that file.
- Retry a 429, a 5xx or a lost reply a few times. Respect `Retry-After`, but never wait longer than 10 seconds at once. If the history still cannot be read, exit with 2 and claim nothing.

**What is compared.** Successful `payment` operations sent by ADDRESS. Two payments match when recipient (including its muxed ID), asset with issuer, amount, and memo type and value are all equal, and they are in different transactions. Two equal operations in one transaction are a deliberate batch, not a retry.

**Levels**

Put matching payments in order of time. Neighbours belong to the same finding while the gap between them is within the window. A finding needs at least two transactions.

| Level | Window | Rule |
|---|---|---|
| `LIKELY` | 24 hours | The memo is a payment reference |
| `POSSIBLE` | 5 minutes | It is not, and the payment is not a routine |

A memo is a payment reference when all of this is true:

- At most 3 transactions carry it, and they all make the same payments: the same recipients, assets and amounts. A payroll batch that was sent twice fits this.
- The account normally uses a new memo each time. At least 10 of its transactions have a memo, and at least 80% of those carry a memo that no other transaction has.

A payment is a routine when more than 5 of the gaps between its matching payments are within 5 minutes, counted over the whole scan. A bot that pays the same amount every minute is a routine. A salary that is the same every month and went out twice once is not.

Deposit tags are the main source of false alarms. An exchange gives a customer one memo for every deposit, so the same memo with different amounts is normal.

**Output**

```json
{
  "version": 1,
  "network": "Public Global Stellar Network ; September 2015",
  "address": "G...",
  "checked": 799,
  "from": "2026-12-01T00:00:00Z",
  "to": "2026-12-22T08:19:35Z",
  "reachedEnd": false,
  "noisy": false,
  "findings": [
    {
      "level": "LIKELY",
      "recipient": "G...",
      "asset": "USDC:G...",
      "amount": "10.0000000",
      "memo": "text:claim:1042",
      "extra": "10.0000000",
      "gapSeconds": 50,
      "payments": [{ "hash": "...", "at": "2026-12-21T10:00:00Z" }]
    }
  ]
}
```

- `checked` counts the compared payments. `from` and `to` are the oldest and newest of them, or `null`. `reachedEnd` is `true` only when the server had no older records. That is not the account's whole history: the public Horizon server keeps about one year. Never call a scan complete.
- `asset` is `XLM` or `CODE:ISSUER`. `memo` is `null` without a memo. `recipient` is the muxed address if there is one.
- `payments` has one entry per transaction, oldest first. `extra` is everything that was paid after the first transaction, exact to seven decimals. `gapSeconds` is the longest gap between neighbours in the finding.
- Findings are sorted by level, `LIKELY` first, then newest first.
- `noisy` is `true` when there are more than 5 `POSSIBLE` findings. A check of 24 random public accounts showed why: bots and accounts that send dust repeat small payments all day, so a quick repeat says little there. It can also mean that something went wrong many times. Hide nothing in the JSON, and explain both readings in the text.
- The text shows every `LIKELY` finding but at most 10 `POSSIBLE` ones. Say how many were left out and that `--json` has them all.
- Without `--json`, print the same facts for a person: how much was checked, over which period, whether older records were left unread, and for each finding what to compare. Say that a finding is a reason to look, not proof.
- Exit codes: 0 nothing found, 1 at least one finding, 2 could not scan.
- Memos and asset codes come from strangers. Never print control characters from them to a terminal.

## Done when

- `npm run build` and `npm test` pass.
- `node --test acceptance/scan.test.mjs` passes. It uses a fake Horizon, plus one Testnet case that scans an account made by `algol test`.
- The existing acceptance tests still pass.
- README has a short section on `scan`, including what it cannot know.

## Out of scope

Path payments, claimable balances, smart contract payments, a watch mode, and guessing the cause of a finding.
