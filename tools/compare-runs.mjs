#!/usr/bin/env node
// Compares two run summaries and prints what differs. Reads only.
//
//   node tools/compare-runs.mjs <run-summary.json> <run-summary.json>
//
// A session folder, such as logs/<session>, may be given in place of the file.

import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function load(target) {
  const file = statSync(target).isDirectory() ? path.join(target, 'run-summary.json') : target;
  return JSON.parse(readFileSync(file, 'utf8'));
}

const show = (value) => (value === null || value === undefined ? 'unknown' : String(value));

// Lines for every number or text that differs, then a line for each step that
// appears in only one run. Nothing is printed for what matches.
export function compareSummaries(a, b) {
  const lines = [];
  const diff = (label, x, y) => { if (show(x) !== show(y)) lines.push(`${label}: ${show(x)} -> ${show(y)}`); };

  diff('status', a.status, b.status);
  diff('calls', a.calls?.total, b.calls?.total);
  diff('tokens in', a.calls?.tokens_in, b.calls?.tokens_in);
  diff('tokens out', a.calls?.tokens_out, b.calls?.tokens_out);
  diff('retries', a.providers?.retries, b.providers?.retries);
  diff('failures', a.providers?.failures, b.providers?.failures);
  diff('fallbacks used', a.providers?.fallbacks_used, b.providers?.fallbacks_used);
  diff('files read', a.files?.read, b.files?.read);
  diff('files not read', a.files?.not_read, b.files?.not_read);
  diff('findings kept (errors)', a.findings?.kept?.errors, b.findings?.kept?.errors);
  diff('findings kept (warnings)', a.findings?.kept?.warnings, b.findings?.kept?.warnings);
  diff('findings dropped', a.findings?.dropped?.total, b.findings?.dropped?.total);
  diff('unresolved findings', a.findings?.unresolved, b.findings?.unresolved);
  diff('fix rounds', a.fix?.rounds, b.fix?.rounds);
  diff('test rounds', a.tests?.length, b.tests?.length);

  const steps = new Set([...Object.keys(a.calls?.by_step ?? {}), ...Object.keys(b.calls?.by_step ?? {})]);
  for (const key of [...steps].sort()) {
    const x = a.calls?.by_step?.[key];
    const y = b.calls?.by_step?.[key];
    if (!x) lines.push(`step ${key}: only in the second run (${y.calls} call(s))`);
    else if (!y) lines.push(`step ${key}: only in the first run (${x.calls} call(s))`);
    else diff(`step ${key} calls`, x.calls, y.calls);
  }

  const pagesA = new Map((a.pages ?? []).map((p) => [p.name, p]));
  const pagesB = new Map((b.pages ?? []).map((p) => [p.name, p]));
  for (const name of [...new Set([...pagesA.keys(), ...pagesB.keys()])].sort()) {
    if (!pagesA.has(name)) lines.push(`page ${name}: only in the second run`);
    else if (!pagesB.has(name)) lines.push(`page ${name}: only in the first run`);
    else diff(`page ${name} bytes`, pagesA.get(name).bytes, pagesB.get(name).bytes);
  }
  return lines;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [first, second] = process.argv.slice(2);
  if (!first || !second) {
    console.error('usage: compare-runs.mjs <run-summary.json> <run-summary.json>');
    process.exitCode = 2;
  } else {
    try {
      const lines = compareSummaries(load(first), load(second));
      console.log(lines.length ? lines.join('\n') : 'The two runs match.');
    } catch (err) {
      console.error(`compare-runs: ${err.message.split('\n')[0]}`);
      process.exitCode = 2;
    }
  }
}
