// A small Horizon with invented accounts, for offline tests. Workers must not edit this folder.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { Account, Keypair, MuxedAccount } from "@stellar/stellar-sdk";

const START = Date.parse("2026-12-01T00:00:00Z");
export const account = (name) =>
  Keypair.fromRawEd25519Seed(createHash("sha256").update(name).digest()).publicKey();
export const muxed = (name, id) =>
  new MuxedAccount(new Account(account(name), "0"), String(id)).accountId();
export const hashOf = (name) => createHash("sha256").update(`tx ${name}`).digest("hex");

/** One payment. `at` is in seconds after the start. Payments with the same `tx` share a transaction. */
export function payment({
  tx,
  at,
  from = account("payer"),
  to = "alice",
  amount = "10.0000000",
  memo,
  asset,
  ok = true,
  type = "payment",
  muxed: address,
}) {
  const time = new Date(START + at * 1000).toISOString().replace(".000Z", "Z");
  const [code, issuer] = asset ?? [];
  return {
    type,
    from,
    to: account(to),
    ...(address && { to_muxed: address, to_muxed_id: MuxedAccount.fromAddress(address, "0").id() }),
    amount,
    ...(asset
      ? { asset_type: "credit_alphanum4", asset_code: code, asset_issuer: account(issuer) }
      : { asset_type: "native" }),
    created_at: time,
    transaction_hash: hashOf(tx),
    transaction_successful: ok,
    at,
    memo,
  };
}

/** Serves the payments of one account the way Horizon does: order, limit, cursor, join and links. */
export async function startHorizon(address, payments, { fail } = {}) {
  const requests = [];
  const sorted = [...payments].sort((a, b) => a.at - b.at);
  const records = sorted.map(({ at, memo, ...record }, i) => {
    const id = String(1000 + i);
    const transaction = {
      hash: record.transaction_hash,
      successful: record.transaction_successful,
      created_at: record.created_at,
      source_account: record.from,
      memo_type: memo ? memo[0] : "none",
      ...(memo && { memo: memo[1] }),
    };
    return {
      record: { id, paging_token: id, source_account: record.from, ...record },
      transaction,
    };
  });

  const server = createServer((request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    requests.push(url.pathname);
    const send = (status, body, headers = {}) => {
      response.writeHead(status, { "content-type": "application/hal+json", ...headers });
      response.end(JSON.stringify(body));
    };
    const refusal = url.pathname !== "/" && fail?.(requests.filter((path) => path !== "/").length);
    if (refusal)
      return send(refusal.status, { status: refusal.status, title: "Refused" }, refusal.headers);
    if (url.pathname === "/") {
      return send(200, {
        network_passphrase: "Public Global Stellar Network ; September 2015",
        history_latest_ledger: 1,
      });
    }
    const single = records.find(
      ({ transaction }) => url.pathname === `/transactions/${transaction.hash}`,
    );
    if (single) return send(200, single.transaction);
    if (url.pathname === `/accounts/${address}`)
      return send(200, { id: address, account_id: address });
    if (url.pathname !== `/accounts/${address}/payments`)
      return send(404, { status: 404, title: "Resource Missing" });

    const query = url.searchParams;
    const descending = query.get("order") === "desc";
    const limit = Number(query.get("limit") ?? 10);
    if (limit > 200) return send(400, { status: 400, title: "Bad Request" });
    const cursor = query.get("cursor");
    const ordered = descending ? [...records].reverse() : records;
    const page = ordered
      .filter(({ record }) => !cursor || (descending ? +record.id < +cursor : +record.id > +cursor))
      .slice(0, limit)
      .map(({ record, transaction }) =>
        query.get("join") === "transactions" ? { ...record, transaction } : record,
      );
    const next = new URL(url);
    if (page.length) next.searchParams.set("cursor", page.at(-1).paging_token);
    return send(200, {
      _links: { self: { href: url.href }, next: { href: next.href } },
      _embedded: { records: page },
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => server.close(),
  };
}
