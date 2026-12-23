import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { a, b, accepted, failed, gate, json, landed, pending, trial } from "./fault-server.mjs";

const duplicate = json({ result: { status: "DUPLICATE" } });
const killed = { exitCode: null, timedOut: false, killed: true };
const found = json({ id: 42, result: { status: "FAILED", ledger: 11 } });

describe("requests that overlap a ledger wait or the end of a run", { timeout: 15_000 }, () => {
  test("PENDING then DUPLICATE under drop-send loses two replies for one payment", async (t) => {
    const { proxy, upstream, send, events, inspect } = await trial(t, "drop-send");
    assert.equal(await send("rpc"), null);
    upstream.answer = () => duplicate;
    assert.equal(await send("rpc"), null);
    assert.equal(proxy.evidence.faultHits, 2);
    assert.deepEqual(
      events().map((e) => [e.type, e.count]),
      [
        ["run-started", undefined],
        ["submitted", 2],
        ["reply-lost", 2],
      ],
    );
    const result = await inspect();
    assert.deepEqual(result.txHashes, [a.hash]);
    assert.equal(result.problem, undefined);
  });

  test("a client can hang up before drop-send loses its reply", async (t) => {
    const { proxy, upstream, submit, events } = await trial(t, "drop-send");
    const ledger = gate();
    upstream.lookup = ledger.hold;
    const client = submit("rpc", a);
    await ledger.started;
    client.req.destroy();
    assert.equal(await client.response, null);
    proxy.endRun(failed);
    const disarmed = proxy.disarm();
    assert.equal(proxy.evidence.faultHits, 0);
    ledger.release(landed(a));
    await disarmed;
    assert.equal(proxy.evidence.faultHits, 1);
    assert.equal(events().at(-1).type, "reply-lost");
  });

  test("two acceptances of one hash under crash share a stop and a wait, not a socket error", async (t) => {
    const stop = t.mock.fn(() => true);
    const { proxy, upstream, submit, rpc, events, inspect } = await trial(t, "crash", { stop });
    const ledger = gate();
    upstream.lookup = ledger.hold;
    const first = submit("rpc", a);
    await ledger.started;
    assert.equal(stop.mock.callCount(), 1);
    const secondSend = gate();
    upstream.answer = secondSend.hold;
    const second = submit("rpc", a);
    await secondSend.started;
    secondSend.release(duplicate);
    upstream.answer = () => pending;
    // A separate round trip lets the second acceptance reach the proxy while the first waits.
    await rpc("getHealth", {});
    proxy.endRun(killed);
    const disarmed = proxy.disarm();
    assert.equal(proxy.evidence.faultHits, 0);
    ledger.release(landed(a));
    await disarmed;
    proxy.startRun();
    await rpc("getHealth", {});
    for (const { req } of [first, second]) {
      assert.equal(req.res, null, "the app received response headers");
      assert.equal(req.destroyed, false, "the app received a socket error");
    }
    assert.equal(stop.mock.callCount(), 1);
    assert.deepEqual(upstream.lookups, [a.hash]);
    assert.equal(proxy.evidence.faultHits, 1);
    assert.deepEqual(
      events().map((e) => [e.type, e.count]),
      [
        ["run-started", undefined],
        ["submitted", 2],
        ["app-killed", undefined],
        ["run-ended", undefined],
        ["run-started", undefined],
      ],
    );
    assert.deepEqual((await inspect()).txHashes, [a.hash]);
    await proxy.close();
    assert.deepEqual(await Promise.all([first.response, second.response]), [null, null]);
  });

  test("a landed payment cannot turn a command timeout into a crash hit, even on close", async (t) => {
    const { proxy, upstream, submit, inspect } = await trial(t, "crash", { stop: () => true });
    const ledger = gate();
    upstream.lookup = ledger.hold;
    const client = submit("rpc", a);
    await ledger.started;
    proxy.endRun({ exitCode: null, timedOut: true });
    ledger.release(landed(a));
    await proxy.disarm();
    const expected = {
      faultHits: 0,
      problem: "The command did not stop in time after Stellar accepted the transaction.",
    };
    assert.deepEqual(proxy.evidence, expected);
    assert.deepEqual((await inspect()).txHashes, [a.hash]);
    await proxy.close();
    assert.equal(await client.response, null);
    assert.deepEqual(proxy.evidence, expected);
  });

  test("B lands before A after run 1 ends; events follow replies but payments follow submissions", async (t) => {
    const { proxy, upstream, send, events, inspect } = await trial(t, "drop-send");
    const first = gate();
    const second = gate();
    upstream.lookup = (hash) => (hash === a.hash ? first.hold() : second.hold());
    const replyA = send("rpc", a);
    await first.started;
    const replyB = send("async", b);
    await second.started;
    proxy.endRun(failed);
    const retry = proxy.disarm().then(() => proxy.startRun());
    second.release(landed(b));
    assert.equal(await replyB, null);
    first.release(landed(a));
    assert.equal(await replyA, null);
    await retry;
    assert.deepEqual(
      events().map((e) => [e.run, e.type, e.hash]),
      [
        [1, "run-started", undefined],
        [1, "submitted", a.hash],
        [1, "submitted", b.hash],
        [1, "run-ended", undefined],
        [1, "reply-lost", b.hash],
        [1, "reply-lost", a.hash],
        [2, "run-started", undefined],
      ],
    );
    const result = await inspect();
    assert.deepEqual(
      result.payments.map((p) => p.hash),
      [a.hash, b.hash],
    );
    assert.equal(result.problem, undefined);
    assert.equal(proxy.evidence.faultHits, 2);
  });

  test("a request arriving during disarm still meets the fault and holds up run 2", async (t) => {
    const { proxy, upstream, send, events } = await trial(t, "drop-send");
    const first = gate();
    const late = gate();
    upstream.lookup = (hash) => (hash === a.hash ? first.hold() : late.hold());
    const replyA = send("rpc", a);
    await first.started;
    proxy.endRun(failed);
    const retry = proxy.disarm().then(() => proxy.startRun());
    const replyB = send("rpc", b);
    await late.started;
    first.release(landed(a));
    assert.equal(await replyA, null);
    assert.ok(events().every((event) => event.run === 1));
    late.release(landed(b));
    assert.equal(await replyB, null);
    await retry;
    assert.equal(proxy.evidence.faultHits, 2);
    assert.deepEqual(
      events()
        .slice(-2)
        .map((e) => [e.run, e.type, e.hash]),
      [
        [1, "reply-lost", b.hash],
        [2, "run-started", undefined],
      ],
    );
    assert.deepEqual(await send("rpc"), pending);
  });

  test("Horizon decides at dispatch; run 2 starts without waiting for run 1's lookup", async (t) => {
    const { proxy, upstream, send, horizon, events } = await trial(t, "hide-status");
    await send("rpc");
    const answer = gate();
    upstream.answer = answer.hold;
    const lookup = horizon(`/transactions/${a.hash}`);
    await answer.started;
    proxy.endRun(failed);
    await proxy.disarm();
    proxy.startRun();
    assert.equal(proxy.evidence.faultHits, 0);
    answer.release(found);
    assert.equal((await lookup).status, 404);
    assert.equal(proxy.evidence.faultHits, 1);
    assert.deepEqual(
      events()
        .slice(-2)
        .map((e) => [e.run, e.type, e.hash]),
      [
        [2, "run-started", undefined],
        [1, "status-hidden", a.hash],
      ],
    );
  });

  for (const api of ["rpc", "horizon"]) {
    test(`a submission during a ${api} lookup ${api === "rpc" ? "does" : "does not"} hide the result`, async (t) => {
      const { proxy, upstream, send, horizon, rpc } = await trial(t, "hide-status");
      const answer = gate();
      upstream.answer = answer.hold;
      const lookup =
        api === "rpc"
          ? rpc("getTransaction", { hash: a.hash })
          : horizon(`/transactions/${a.hash}`);
      await answer.started;
      upstream.answer = () => pending;
      assert.deepEqual(await send("rpc"), pending);
      proxy.endRun(failed);
      const disarmed = proxy.disarm();
      answer.release(found);
      const reply = await lookup;
      await disarmed;
      if (api === "rpc") {
        assert.deepEqual(JSON.parse(reply.body), {
          jsonrpc: "2.0",
          id: 42,
          result: { status: "NOT_FOUND", txHash: a.hash },
        });
        assert.equal(proxy.evidence.faultHits, 1);
      } else {
        assert.deepEqual(reply, found);
        assert.equal(proxy.evidence.faultHits, 0);
      }
    });
  }

  test("event counts keep the first time, API and position, separately per run, type and hash", async (t) => {
    const { proxy, upstream, send, events, rpc } = await trial(t, "hide-status");
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    await send("rpc", a);
    const submitted = { ...events().at(-1) };
    upstream.answer = () => found;
    await rpc("getTransaction", { hash: a.hash });
    const hidden = { ...events().at(-1) };
    t.mock.timers.tick(1_000);
    upstream.answer = () => accepted.async;
    await send("async", b);
    await send("async", a);
    await send("async", a);
    upstream.answer = () => found;
    await rpc("getTransaction", { hash: a.hash });
    proxy.endRun(failed);
    await proxy.disarm();
    proxy.startRun();
    upstream.answer = () => accepted.async;
    await send("async", a);
    const all = events();
    assert.deepEqual(all[1], { ...submitted, count: 3 });
    assert.deepEqual(all[2], { ...hidden, count: 2 });
    assert.notEqual(all[3].at, submitted.at);
    assert.deepEqual(
      all.filter((e) => e.hash).map((e) => [e.run, e.type, e.api, e.hash, e.count]),
      [
        [1, "submitted", "rpc", a.hash, 3],
        [1, "status-hidden", undefined, a.hash, 2],
        [1, "submitted", "horizon", b.hash, undefined],
        [2, "submitted", "horizon", a.hash, undefined],
      ],
    );
  });
});
