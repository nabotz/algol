import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { a, b, accepted, failed, gate, json, landed, pending, trial } from "./fault-server.mjs";

const badSequence = json({ extras: { result_codes: { transaction: "tx_bad_seq" } } }, 400);
const refused = {
  rpc: json({ result: { status: "ERROR" } }),
  horizon: badSequence,
  async: json({ tx_status: "ERROR", error_result_xdr: "AAAAAAAAAGT////7AAAAAA==" }, 400),
};

for (const api of ["rpc", "horizon", "async"]) {
  const source = api === "rpc" ? "rpc" : "horizon";
  test(`none forwards ${api} submissions and lookups without interrupting them`, async (t) => {
    const { proxy, upstream, send, rpc, horizon, inspect, events } = await trial(t, "none");
    upstream.answer = () => accepted[api];
    assert.deepEqual(await send(api), accepted[api]);
    const first = upstream.requests[0];
    const envelope =
      api === "rpc"
        ? JSON.parse(first.body).params.transaction
        : new URLSearchParams(first.body || first.url.split("?")[1]).get("tx");
    assert.equal(envelope, a.envelope);
    assert.equal(first.method, "POST");
    assert.equal(
      first.url.split("?")[0],
      { rpc: "/", horizon: "/transactions", async: "/transactions_async" }[api],
    );
    upstream.answer = () => found;
    assert.deepEqual(await rpc("getTransaction", { hash: a.hash }), found);
    assert.deepEqual(await horizon(`/transactions/${a.hash}`), found);
    assert.equal(proxy.evidence.faultHits, 0);
    assert.deepEqual(
      events().map((e) => [e.type, e.api, e.hash]),
      [
        ["run-started", undefined, undefined],
        ["submitted", source, a.hash],
      ],
    );
    assert.deepEqual(upstream.lookups, []);
    assert.deepEqual((await inspect()).txHashes, [a.hash]);
  });

  test(`drop-before cuts every ${api} attempt before forwarding, but not the retry`, async (t) => {
    const { proxy, upstream, send, events, inspect } = await trial(t, "drop-before");
    upstream.answer = () => accepted[api];
    assert.equal(await send(api), null);
    assert.equal(await send(api), null);
    assert.deepEqual(upstream.requests, []);
    assert.equal(proxy.evidence.faultHits, 2);
    assert.equal(proxy.evidence.problem, undefined);
    assert.deepEqual((await inspect()).txHashes, []);
    assert.deepEqual(upstream.lookups, []);
    proxy.endRun(failed);
    await proxy.disarm();
    proxy.startRun();
    assert.deepEqual(await send(api), accepted[api]);
    assert.deepEqual((await inspect()).txHashes, [a.hash]);
    assert.deepEqual(
      events()
        .filter((e) => e.hash)
        .map((e) => [e.run, e.type, e.api, e.hash, e.count]),
      [
        [1, "not-sent", source, a.hash, 2],
        [2, "submitted", source, a.hash, undefined],
      ],
    );
    assert.equal(proxy.evidence.faultHits, 2);
  });

  test(
    `drop-send loses the ${api} reply only after a receipt, even FAILED`,
    { timeout: 10_000 },
    async (t) => {
      const { proxy, upstream, send, events, inspect } = await trial(t, "drop-send");
      upstream.answer = () => accepted[api];
      const ledger = gate();
      upstream.lookup = ledger.hold;
      const response = send(api);
      assert.equal(await ledger.started, a.hash);
      assert.equal(proxy.evidence.faultHits, 0);
      ledger.release(landed(a, "FAILED"));
      assert.equal(await response, null);
      assert.equal(proxy.evidence.faultHits, 1);
      assert.equal(events().at(-1).type, "reply-lost");
      assert.equal(events().at(-1).hash, a.hash);
      const result = await inspect();
      assert.equal(result.paid, 0);
      assert.equal(result.problem, undefined);
    },
  );

  for (const fault of ["drop-send", "hide-status", "crash"]) {
    test(`${fault} passes a definite ${api} refusal through unchanged`, async (t) => {
      const stop = t.mock.fn(() => true);
      const { proxy, upstream, send, events, inspect } = await trial(t, fault, { stop });
      upstream.answer = () => refused[api];
      assert.deepEqual(await send(api), refused[api]);
      if (api === "rpc") {
        const busy = json({ result: { status: "TRY_AGAIN_LATER" } });
        upstream.answer = () => busy;
        assert.deepEqual(await send(api), busy);
      }
      proxy.endRun(failed);
      await proxy.disarm();
      assert.equal(stop.mock.callCount(), 0);
      assert.equal(proxy.evidence.faultHits, 0);
      assert.equal(proxy.evidence.problem, undefined);
      assert.deepEqual(
        events().map((e) => e.type),
        ["run-started", "submitted", "run-ended"],
      );
      assert.equal((await inspect()).paid, 0);
      assert.deepEqual(upstream.lookups, []);
    });
  }

  for (const lost of [false, true]) {
    test(`${api}: refusal cannot erase an earlier ${lost ? "lost reply" : "acceptance"}, even across runs`, async (t) => {
      const { proxy, upstream, send, inspect } = await trial(t, "none");
      const first = lost ? null : accepted[api];
      upstream.answer = () => first;
      assert.deepEqual(await send(api), first);
      upstream.answer = () => refused[api];
      assert.deepEqual(await send(api), refused[api]);
      proxy.endRun(failed);
      await proxy.disarm();
      proxy.startRun();
      assert.deepEqual(await send(api), refused[api]);
      assert.deepEqual(upstream.lookups, []);
      const result = await inspect();
      assert.deepEqual(upstream.lookups, [a.hash]);
      assert.deepEqual(result.txHashes, [a.hash]);
      assert.equal(result.problem, undefined);
      assert.equal(proxy.evidence.problem, undefined);
    });
  }
}

for (const [api, name, reply] of [
  ["horizon", "timeout", json({ title: "Timeout" }, 504)],
  ["horizon", "unreadable 400", { status: 400, type: "text/plain", body: "bad gateway" }],
  [
    "horizon",
    "failed transaction",
    json({ extras: { result_codes: { transaction: "tx_failed" } } }, 400),
  ],
  [
    "horizon",
    "failed fee bump",
    json({ extras: { result_codes: { transaction: "tx_fee_bump_inner_failed" } } }, 400),
  ],
  ["async", "failed transaction", json({ error_result_xdr: "AAAAAAAAAGT/////AAAAAAAAAAA=" }, 400)],
  ["async", "unreadable result", json({ error_result_xdr: "broken" }, 400)],
]) {
  test(`drop-send does not mistake a ${api} ${name} for a refusal`, async (t) => {
    const { proxy, upstream, send } = await trial(t, "drop-send");
    upstream.answer = () => reply;
    upstream.lookup = () => landed(a, "FAILED");
    assert.equal(await send(api), null);
    assert.deepEqual(upstream.lookups, [a.hash]);
    assert.equal(proxy.evidence.faultHits, 1);
  });
}

for (const [fault, api] of [
  ["drop-send", "rpc"],
  ["drop-send", "horizon"],
  ["drop-send", "async"],
  ["hide-status", "horizon"],
]) {
  for (const expired of [true, false]) {
    test(
      `${fault} returns the held ${api} reply without a hit on ${expired ? "expiry" : "timeout"}`,
      { timeout: 3_000 },
      async (t) => {
        const { proxy, upstream, send, events } = await trial(t, fault, {
          timeout: expired ? 5_000 : 50,
        });
        upstream.answer = () => accepted[api];
        const missing = {
          status: "NOT_FOUND",
          oldestLedger: 10,
          latestLedger: 11,
          latestLedgerCloseTime: a.maxTime + 1,
        };
        upstream.lookup = () => (expired ? missing : Promise.withResolvers().promise);
        assert.deepEqual(await send(api), accepted[api]);
        assert.deepEqual(upstream.lookups, [a.hash]);
        assert.equal(proxy.evidence.faultHits, 0);
        assert.equal(proxy.evidence.problem, undefined);
        assert.deepEqual(
          events().map((e) => e.type),
          ["run-started", "submitted"],
        );
      },
    );
  }
}

const bounds = {
  latestLedger: 12,
  latestLedgerCloseTime: "123",
  oldestLedger: 9,
  oldestLedgerCloseTime: "100",
};
const found = json({ id: "look", result: { status: "SUCCESS", ...bounds, ledger: 11 } });
const missing = json({
  jsonrpc: "2.0",
  id: "look",
  result: { status: "NOT_FOUND", txHash: a.hash, ...bounds },
});

function problem(reply, status, title) {
  assert.equal(reply.status, status);
  assert.equal(reply.type, "application/problem+json; charset=utf-8");
  const body = JSON.parse(reply.body);
  assert.equal(body.status, status);
  assert.equal(body.title, title);
}

for (const status of ["SUCCESS", "FAILED"]) {
  test(`hide-status returns 504 for synchronous Horizon after ${status}`, async (t) => {
    const { proxy, upstream, send, events } = await trial(t, "hide-status");
    upstream.answer = () => accepted.horizon;
    upstream.lookup = () => landed(a, status);
    problem(await send("horizon"), 504, "Timeout");
    assert.deepEqual(upstream.lookups, [a.hash]);
    assert.equal(proxy.evidence.faultHits, 1);
    assert.deepEqual(
      events().map((e) => e.type),
      ["run-started", "submitted", "reply-lost"],
    );
  });
}

test("hide-status passes through async and RPC sends, then hides only real results for submitted hashes", async (t) => {
  const { proxy, upstream, send, rpc, horizon, events } = await trial(t, "hide-status");
  upstream.answer = () => accepted.async;
  assert.deepEqual(await send("async"), accepted.async);
  upstream.answer = () => pending;
  assert.deepEqual(await send("rpc"), pending);
  assert.deepEqual(upstream.lookups, []);
  const lookup = (hash) => rpc("getTransaction", { hash });
  const get = (hash) => horizon(`/transactions/${hash}?include_failed=true`);
  const real404 = json({ reason: "not here" }, 404);
  upstream.answer = () => real404;
  assert.deepEqual(await get(a.hash), real404);
  upstream.answer = () => missing;
  assert.deepEqual(await lookup(a.hash), missing);
  upstream.answer = () => found;
  assert.deepEqual(await lookup(b.hash), found);
  assert.deepEqual(await get(b.hash), found);
  assert.equal(proxy.evidence.faultHits, 0);
  assert.deepEqual(await lookup(a.hash), missing);
  problem(await get(a.hash.toUpperCase()), 404, "Resource Missing");
  assert.equal(proxy.evidence.faultHits, 2);
  assert.deepEqual(
    events().map((e) => [e.type, e.hash, e.count]),
    [
      ["run-started", undefined, undefined],
      ["submitted", a.hash, 2],
      ["status-hidden", a.hash, 2],
    ],
  );
  proxy.endRun(failed);
  await proxy.disarm();
  proxy.startRun();
  assert.deepEqual(await lookup(a.hash), found);
  assert.deepEqual(await get(a.hash), found);
  assert.equal(proxy.evidence.faultHits, 2);
});

test(
  "unrelated traffic is opaque, and an open event stream neither buffers nor blocks disarm",
  { timeout: 10_000 },
  async (t) => {
    const { proxy, upstream, rpc, horizon, horizonRequest, events } = await trial(t, "hide-status");
    const raw = { status: 202, type: "text/plain", body: "not JSON" };
    upstream.answer = () => raw;
    assert.deepEqual(await rpc("getHealth", {}), raw);
    assert.deepEqual(await horizon("/accounts?x=1", "opaque", { "x-trace": "test" }), raw);
    const request = upstream.requests[1];
    assert.equal(request.url, "/accounts?x=1");
    assert.equal(request.headers["x-trace"], "test");
    assert.equal(request.body, "opaque");
    upstream.answer = (_, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
    };
    const stream = horizonRequest("/transactions?cursor=now");
    try {
      const reply = await stream.response;
      const [chunk] = await once(reply, "data");
      assert.equal(chunk.toString(), "data: first\n\n");
      await proxy.disarm();
      assert.equal(reply.complete, false);
      assert.equal(reply.destroyed, false);
      assert.deepEqual(
        events().map((e) => e.type),
        ["run-started"],
      );
      assert.equal(proxy.evidence.faultHits, 0);
      assert.equal(proxy.evidence.problem, undefined);
    } finally {
      stream.req.destroy();
    }
  },
);
