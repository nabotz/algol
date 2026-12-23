import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { TrialEvent } from "./events.js";
import type { Payment } from "./ledger.js";
import type { Fault, Run, Verdict } from "./verdict.js";

export type ReportTrial = {
  fault: Fault;
  verdict: Verdict;
  reason: string;
  amount: string;
  asset: string;
  runs: Run[];
  events: TrialEvent[];
  payments: Payment[];
};
export type SaveReport = (trials: ReportTrial[], failure?: string) => Promise<void>;

export async function prepareReport(file: string): Promise<SaveReport> {
  const started = new Date().toISOString();
  const save: SaveReport = (trials, failure) => writeFile(file, page(started, trials, failure));
  await mkdir(dirname(file), { recursive: true });
  // Prove we can write the file and retire any old result before contacting Testnet.
  await save([], "The test has not finished.");
  return save;
}

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escape(value: string | number) {
  return String(value).replace(/[&<>"']/g, (c) => entities[c]);
}

function time(at: string, clockOnly = false) {
  const label = clockOnly ? at.slice(11, -1) : at.slice(0, 19).replace("T", " ") + " UTC";
  return `<time datetime="${escape(at)}">${escape(label)}</time>`;
}

function paymentAmount({ amount, asset }: ReportTrial, count = 1) {
  const [code] = asset.split(":", 1);
  return `${count * Number(amount)} ${code}`;
}

function summary(trials: ReportTrial[], incomplete: boolean) {
  const double = trials.findIndex((t) => t.verdict === "DOUBLE_PAID");
  if (double >= 0) {
    const trial = trials[double];
    return `<h1>This app can pay twice.</h1>
      <p>In <a href="#trial-${double + 1}">trial ${double + 1}</a>, the recipient got ${escape(paymentAmount(trial, trial.payments.length))} instead of ${escape(paymentAmount(trial))}.</p>`;
  }
  if (trials.some((t) => t.fault === "none" && t.verdict === "NOT_PAID")) {
    return `<h1>The app never paid in the control trial, so we can’t tell if retries are safe.</h1><p>Fix the setup and run the test again.</p>`;
  }
  if (incomplete || trials.some((t) => t.verdict === "UNKNOWN")) {
    return `<h1>We can’t rule out a double payment.</h1><p>Algol couldn’t verify every trial.</p>`;
  }
  const mismatch = trials.find(
    (t) => t.verdict === "FALSE_SUCCESS" || t.verdict === "FALSE_FAILURE",
  );
  if (mismatch)
    return `<h1>No double payment was seen.</h1><p>But the app’s answer disagreed with the ledger.</p>`;
  if (trials.some((t) => t.verdict === "NOT_PAID")) {
    return `<h1>No double payment was seen.</h1><p>At least one trial ended without a payment.</p>`;
  }
  return `<h1>The app paid once ${trials.length === 1 ? "in this trial" : "in every trial"}.</h1><p>The app’s final answer agreed with the ledger.</p>`;
}

function answer(run: Run) {
  if (run.timedOut) return "Timed out";
  if (run.exitCode === null) return "No answer";
  return run.exitCode === 0 ? "Paid" : "Failed";
}

function describe(event: TrialEvent, payments: Payment[]) {
  switch (event.type) {
    case "run-started":
      return event.run === 1
        ? "The app started."
        : "Algol started the app again with the same command.";
    case "app-killed":
      return "Algol stopped the app as soon as Stellar accepted the transaction.";
    case "run-ended":
      if (event.exitCode === null)
        return event.timedOut ? "The app ran out of time." : "The app gave no answer.";
      return `The app reported “${answer(event).toLowerCase()}” (exit ${event.exitCode}).`;
    case "submitted":
      return `The app sent a transaction through ${event.api === "rpc" ? "RPC" : "Horizon"}.`;
    case "not-sent":
      return "Algol cut the connection before sending the transaction.";
    case "reply-lost":
      return payments.some((p) => p.hash === event.hash)
        ? "The payment went through, but the app never got the reply."
        : "The transaction reached the ledger, but the app never got the reply.";
    case "status-hidden":
      return "The app asked for the result. Algol replied “not found”.";
  }
}

function steps({ events, payments }: ReportTrial) {
  return events
    .map((event) => {
      const hash = "hash" in event ? ` <code>${escape(event.hash.slice(0, 8))}…</code>` : "";
      const count = event.count ? ` <strong>(${escape(event.count)} times)</strong>` : "";
      return `<li>${time(event.at, true)}<span>Run ${escape(event.run)}</span>
      <div>${escape(describe(event, payments))}${count}${hash}</div></li>`;
    })
    .join("");
}

function receipts(payments: Payment[]) {
  if (!payments.length) return "";
  return `<h3>Payments on the ledger</h3><ol class="receipts">${payments
    .map(
      ({ hash, ledger, at }, i) => `
    <li><strong>Payment ${i + 1}</strong> · Ledger ${escape(ledger)} ${time(at)}
      <a href="https://stellar.expert/explorer/testnet/tx/${escape(hash)}">${escape(hash)}</a></li>`,
    )
    .join("")}</ol>`;
}

const scenarios = {
  none: "No network interruption",
  "drop-before": "Connection cut before sending",
  "drop-send": "Reply lost after submission",
  "hide-status": "Transaction status hidden",
  crash: "Crash after submission",
};

function section(trial: ReportTrial, i: number) {
  const { fault, verdict, runs, payments, reason } = trial;
  const unknown = verdict === "UNKNOWN";
  const tone = verdict === "PASS" ? "good" : unknown || verdict === "NOT_PAID" ? "caution" : "bad";
  const count = payments.length;
  const total = `${count} ${count === 1 ? "payment" : "payments"}, ${paymentAmount(trial, count)}`;
  const said = runs
    .map((run, index) => (index ? answer(run).toLowerCase() : answer(run)))
    .join(", then ");
  return `<section data-fault="${escape(fault)}" data-verdict="${escape(verdict)}" id="trial-${i + 1}">
    <div class="row"><span>Trial ${i + 1} <code>${escape(fault)}</code></span><b class="${tone}">${escape(verdict)}</b></div>
    <h2>${unknown ? "Outcome not proven" : escape(scenarios[fault])}</h2>
    <dl>
      <div><dt>The app said</dt><dd>${escape(said)}</dd></div>
      <div><dt>The ledger shows</dt><dd>${escape(total)}</dd>${unknown ? "<small>Count may be incomplete</small>" : ""}</div>
    </dl>
    <p>${escape(reason)}</p>
    <h3>What Algol saw <span>UTC</span></h3><ol class="steps">${steps(trial)}</ol>
    ${receipts(payments)}
  </section>`;
}

function page(started: string, trials: ReportTrial[], failure?: string) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Algol · Testnet payment report</title>
<style>${styles}</style>
</head><body>
<header class="row"><div><strong>Algol</strong> Payment test</div>${time(started)}</header>
<main>
  <div class="intro">
    ${summary(trials, !!failure)}
    <p class="note">Stellar Testnet uses test money. This shows what can happen, not what happened to a customer.</p>
  </div>
  ${failure ? `<aside><h2>Incomplete test</h2><p>${escape(failure)}</p></aside>` : ""}
  ${trials.map(section).join("\n")}
  ${trials.length ? `<p class="note">The ledger is Stellar’s public record of transactions. Its clock can differ from Algol’s. Each payment links to its transaction on Stellar Expert.</p>` : ""}
</main></body></html>`;
}

const styles = `
:root {
  color-scheme: light dark;
  --page: #f6f7fa; --paper: #fff; --ink: #19243a; --muted: #596579; --line: #dce1e9;
  --link: #394fc1; --good: #08664e; --bad: #ae3323; --caution: #855006;
}
@media screen and (prefers-color-scheme: dark) {
  :root {
    --page: #11151d; --paper: #1b212d; --ink: #edf1fb; --muted: #b0bbce; --line: #384153;
    --link: #a8b9ff; --good: #7ddcb9; --bad: #ff9988; --caution: #f7c573;
  }
}
* { box-sizing: border-box }
body {
  margin: auto; padding: 0 1rem 3rem; max-width: 56rem; background: var(--page); color: var(--ink);
  font: 1rem/1.55 system-ui, sans-serif; overflow-wrap: anywhere;
}
h1, h2, h3, p, dl, dd, ol { margin: 0 }
h1, h2 { line-height: 1.15; text-wrap: balance }
a { color: var(--link); text-underline-offset: .2em }
a:hover { text-decoration-thickness: 2px }
.row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .5rem; color: var(--muted); font-size: .875rem }
header { padding: 1.5rem 0; border-bottom: 1px solid var(--line) }
header strong { color: var(--ink); font-size: 1.25rem; letter-spacing: -.04em; margin-right: .65rem }
header strong::before { content: ''; display: inline-block; width: .75em; height: .75em; border-radius: 50%; background: var(--link); box-shadow: .45em -.15em 0 -.15em var(--link); margin-right: .6em }
.intro { padding: clamp(2rem, 6vw, 3.5rem) 0; font-size: 1.125rem }
h1 { font: 500 clamp(2.25rem, 6vw, 3.5rem)/1.07 Georgia, serif; letter-spacing: -.035em; margin-bottom: 1rem }
.note { font-size: .875rem; margin-top: .75rem; color: var(--muted) }
section, aside { background: var(--paper); border: 1px solid var(--line); border-radius: 1rem; padding: clamp(1rem, 4vw, 2rem); margin-bottom: 1.5rem; scroll-margin-top: 1rem }
aside { border-left: .3rem solid var(--caution) }
h2 { margin-top: .75rem; font-size: clamp(1.35rem, 4vw, 1.65rem); letter-spacing: -.025em }
aside h2 { margin: 0 0 .5rem }
code, b, .receipts a { font: .875rem/1.5 ui-monospace, Consolas, monospace }
code { color: var(--muted); white-space: nowrap }
.row code { margin-left: .6rem }
b { border-radius: .35rem; padding: .2rem .55rem; font-size: .8125rem; font-weight: 700; background: color-mix(in srgb, currentColor 10%, transparent) }
.good { color: var(--good) } .bad { color: var(--bad) } .caution { color: var(--caution) }
dl { display: grid; grid-template-columns: 1fr 1fr; border-block: 1px solid var(--line); padding: 1.15rem 0; margin: 1.25rem 0 1rem }
dl div:first-child { padding-right: 1rem }
dl div + div { padding-left: clamp(1rem, 4vw, 2rem); border-left: 1px solid var(--line) }
dt, small, h3 span, .steps span, time { color: var(--muted); font-size: .8125rem; font-weight: 500 }
dd { margin-top: .3rem; font-size: clamp(1.05rem, 3vw, 1.35rem); font-weight: 650; line-height: 1.35; text-wrap: balance }
h3 { font-size: 1rem; margin: 1.75rem 0 .6rem }
h3 span { margin-left: .25rem }
ol { list-style: none; padding: 0; font-size: .9375rem }
time { font-variant-numeric: tabular-nums }
.steps li { display: grid; grid-template-columns: 6rem 3.5rem 1fr; align-items: baseline; gap: .5rem; padding: .35rem 0 }
.receipts li { border-top: 1px solid var(--line); padding-top: .8rem; margin-top: .8rem; color: var(--muted); font-size: .875rem }
.receipts strong { color: var(--ink) }
.receipts time::before { content: '· ' }
.receipts a { display: block; margin-top: .25rem }
@media (max-width: 35rem) {
  header { padding: 1rem 0 }
  .steps li { grid-template-columns: max-content 1fr; gap: .1rem .7rem; padding: .55rem 0 }
  .steps div { grid-column: 1 / -1 }
  .receipts time { display: block }
  .receipts time::before { content: none }
}
@media print {
  :root { color-scheme: light; --page: white; --ink: black; --muted: #333; font-size: 10pt }
  body { padding: 0; max-width: none }
  section, aside, li { break-inside: avoid }
  section, aside, .intro { padding: 1.25rem }
  .intro { padding-inline: 0 }
  h1 { font-size: 26pt }
  h3 { break-after: avoid }
}`;
