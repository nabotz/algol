# 002 Horizon, and no code change in the tested app

Most existing payment apps still submit through Horizon, and the Stellar SDK refuses a plain `http://` address unless the app allows it. After this task Algol can test such an app as it is.

## Build

**One HTTPS proxy for RPC and Horizon**

- `STELLAR_RPC_URL` and the new `STELLAR_HORIZON_URL` are `https://127.0.0.1:PORT` addresses. They may share a port or not.
- Create a certificate for each `algol` process. Its private key stays in memory and never touches the disk. A small, well-known dependency is fine for this, because Node cannot create certificates itself.
- The command trusts it through `NODE_EXTRA_CA_CERTS`. If that variable is already set, the command must trust both. Remove the temporary file afterwards.
- This is known to work with unmodified Stellar SDK 13.3 and 17.5 clients.

**Horizon**

- New option `--horizon URL`, default `https://horizon-testnet.stellar.org`. Refuse any network other than Testnet before anything else happens. Horizon's root (`/`) reports `network_passphrase`.
- Both `POST /transactions` and `POST /transactions_async` are submissions. All other requests pass through unchanged, with their query, status and content type.
- A submission through Horizon and one through RPC are the same kind of evidence. The same transaction sent to both is one transaction.
- Keep verifying through RPC, as today. Horizon only forwards.

| Fault | On Horizon |
|---|---|
| `drop-before` | Cut the connection of a submission without forwarding it |
| `drop-send` | Forward it, wait until the transaction is in a ledger, then cut the connection |
| `hide-status` | Forward it. `POST /transactions` answers with Horizon's own 504 "Timeout" error once the transaction is in a ledger. `GET /transactions/HASH` answers with Horizon's own 404 for transactions that the app submitted. The reply of `/transactions_async` passes through |

**What a Horizon reply proves**

- `tx_failed` and `tx_fee_bump_inner_failed` do not settle it. The transaction usually failed in a ledger and used its sequence number, but the network can also give these codes when it refuses a malformed operation. Look it up through RPC.
- Any other transaction result code in a 400 reply means that this submission was refused. It needs no wait for the time bounds. The same transaction can still land if another submission of it was accepted.
- A 504, another 5xx or no reply proves nothing. Look the transaction up through RPC.

## Done when

- `npm run build` and `npm test` pass.
- `node --test --test-concurrency=1 acceptance/gate.test.mjs acceptance/horizon.test.mjs` passes on Testnet.
- Add offline tests only for logic that the acceptance tests cannot reach, such as reading a Horizon error reply.
- README: explain the two variables and that no `allowHttp` is needed. The examples in `examples/` no longer pass it.

## Out of scope

Clients that are not Node.js, `scan`, reports, CI, assets other than XLM, smart contract payments, and hiding payments in other Horizon lists such as `/accounts/ID/payments`.
