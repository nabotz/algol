// Shared by the acceptance tests. Workers must not edit this folder.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { transfersOnLedger } from "./ledger.mjs";

export const LIVE = { timeout: 300_000 };
export const PUBLIC = "Public Global Stellar Network ; September 2015";
const SECRET = /\bS[A-Z2-7]{55}\b/;

export function algol(args, env = {}, cli = "dist/cli.js") {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export async function runTrial(fault, command, { env, options = [] } = {}) {
  const result = await algol(
    ["test", "--fault", fault, ...options, "--json", "--", ...command],
    env,
  );
  assert.doesNotMatch(result.stdout + result.stderr, SECRET, "a secret key was printed");
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    assert.fail(`stdout is not JSON (exit ${result.code}): ${result.stdout}\n${result.stderr}`);
  }
  assert.equal(report.version, 1);
  assert.equal(report.trials.length, 1);
  const [trial] = report.trials;
  assert.equal(trial.fault, fault);
  assert.equal(trial.expected, 1);
  return { code: result.code, trial };
}

export async function assertLedgerAgrees(trial) {
  const transfers = await transfersOnLedger(trial);
  for (const { asset, amount } of transfers) {
    assert.equal(asset, trial.asset ?? "XLM");
    assert.equal(amount, trial.amount);
  }
  assert.deepEqual(
    [...trial.txHashes].sort(),
    transfers.map((t) => t.hash).sort(),
    "Horizon disagrees with Algol",
  );
  assert.equal(trial.paid, transfers.length);
}

/** A server that claims to be the public network. Returns its address and the requests it gets. */
export async function startPublicNetwork(answer) {
  const requests = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const call = { path: request.url, ...(body && JSON.parse(body)) };
      requests.push(call.method ?? call.path);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(answer(call)));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => server.close(),
  };
}

/** Passes everything on to a Testnet server, but hangs up instead of answering when lose(name, count) says so. */
export async function startRelay(upstream, lose) {
  const seen = {};
  const lost = {};
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += chunk;
      const headers = Object.fromEntries(
        ["accept", "content-type"]
          .filter((key) => request.headers[key])
          .map((key) => [key, request.headers[key]]),
      );
      const reply = await fetch(new URL(`.${request.url}`, upstream), {
        method: request.method,
        headers,
        body: body || undefined,
      });
      const answer = await reply.text();
      const name = body.startsWith("{")
        ? JSON.parse(body).method
        : `${request.method} ${request.url}`;
      seen[name] = (seen[name] ?? 0) + 1;
      if (lose(name, seen[name])) {
        lost[name] = (lost[name] ?? 0) + 1;
        response.destroy();
        return;
      }
      response.writeHead(reply.status, { "content-type": reply.headers.get("content-type") });
      response.end(answer);
    } catch {
      response.destroy();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, lost, close: () => server.close() };
}
