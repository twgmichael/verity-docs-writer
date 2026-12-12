// The call budget: how many requests a run makes. A change that raises these
// numbers must say why. The stand-in provider costs nothing and records every
// request, and each run's summary must agree with that record.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from './harness.mjs';

// Calls the design allows: scan batches, one about call if there is a README, two
// per page (the writer asks to use its tool, then says it is done), three LLM
// checks per test round, and one fix call per page with errors in each fix round.
const budget = ({ scans, about = 0, pages, rounds = 1, fixes = 0 }) => scans + about + 2 * pages + 3 * rounds + fixes;

function project(t, env = {}) {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const made = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record, ...env });
  const requests = () => readFileSync(record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const summaries = () => {
    const logs = path.join(made.tmp, 'logs');
    return readdirSync(logs).sort()
      .filter((s) => readdirSync(path.join(logs, s)).includes('run-summary.json'))
      .map((s) => JSON.parse(readFileSync(path.join(logs, s, 'run-summary.json'), 'utf8')));
  };
  return { ...made, requests, summaries };
}

// The failure message lists the calls by step, so the new one is easy to find.
function within(summary, expected, label) {
  const steps = Object.entries(summary.calls.by_step).map(([k, v]) => `  ${k}: ${v.calls}`).join('\n');
  assert.equal(summary.calls.total, expected, `${label}: expected ${expected} calls, made ${summary.calls.total}\n${steps}`);
  const sum = Object.values(summary.calls.by_step).reduce((n, s) => n + s.calls, 0);
  assert.equal(sum, summary.calls.total, `${label}: calls by step do not add up to the total`);
}

// Nothing may ask the model to list or search the project. The only tool any
// request offers is the one that writes a page.
function noProjectAccess(requests) {
  for (const request of requests) {
    for (const tool of request.tools ?? []) assert.equal(tool.name, 'write_file', `a request offered the tool ${tool.name}`);
  }
}

const perl = (repo) => {
  for (const dir of ['routes', 'app', 'database']) rmSync(path.join(repo, dir), { recursive: true, force: true });
  rmSync(path.join(repo, 'composer.json'));
  writeFileSync(path.join(repo, 'main.pl'), 'print "hi";\n');
  writeFileSync(path.join(repo, 'README.md'), '# Todo\nKeeps a list.\n');
};

test('budget: Laravel and Nova, no errors', (t) => {
  const { run, ok, requests, summaries } = project(t);
  ok(run());
  const [summary] = summaries();
  within(summary, budget({ scans: 1, pages: 5 }), 'Laravel and Nova');
  assert.equal(summary.calls.total, requests().length);
  noProjectAccess(requests());
});

test('budget: Laravel without Nova, no errors', (t) => {
  const { repo, run, ok, requests, summaries } = project(t);
  writeFileSync(path.join(repo, 'composer.json'), '{"require":{"laravel/framework":"*"}}');
  ok(run());
  within(summaries()[0], budget({ scans: 1, pages: 4 }), 'Laravel');
  assert.equal(summaries()[0].calls.total, requests().length);
});

test('budget: the default plugin, one file, no README', (t) => {
  const { repo, run, ok, requests, summaries } = project(t);
  rmSync(repo, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, 'main.zz'), 'visible-source');
  ok(run());
  within(summaries()[0], budget({ scans: 1, pages: 2 }), 'default');
  assert.equal(summaries()[0].calls.total, requests().length);
  noProjectAccess(requests());
});

test('budget: Perl, with a README', (t) => {
  const { repo, run, ok, requests, summaries } = project(t);
  perl(repo);
  ok(run());
  // The stand-in finds no entry points or data, so those two pages are skipped.
  within(summaries()[0], budget({ scans: 1, about: 1, pages: 2 }), 'Perl');
  assert.equal(summaries()[0].calls.total, requests().length);
  noProjectAccess(requests());
});

test('budget: one fix round adds its fix call and a second test round', (t) => {
  const { run, ok, summaries } = project(t, { STUB_REVIEW: 'once' });
  ok(run());
  const [summary] = summaries();
  within(summary, budget({ scans: 1, pages: 5, rounds: 2, fixes: 1 }), 'one fix round');
  assert.equal(summary.fix.rounds, 1);
  assert.equal(summary.tests.length, 2);
});

test('budget: three fix rounds is the most, then the run stops', (t) => {
  const { run, summaries } = project(t, { STUB_REVIEW: 'real' });
  const result = run();
  assert.equal(result.status, 2, result.stdout + result.stderr);
  const [summary] = summaries();
  within(summary, budget({ scans: 1, pages: 5, rounds: 4, fixes: 3 }), 'three fix rounds');
  assert.equal(summary.status, 'stopped');
  assert.equal(summary.fix.rounds, 3);
  assert.equal(summary.findings.unresolved, 1);
});

test('budget: a resumed run makes no call for finished work', (t) => {
  const { home, run, drafts, ok, summaries } = project(t);
  ok(run());
  const folder = drafts()[0];
  ok(run('--resume', folder));
  const [first, second] = summaries();
  // Only the checks run again: scans and pages are already done.
  within(second, budget({ scans: 0, pages: 0 }), 'resumed run');
  assert.equal(second.resumed_from, first.session);
  assert.ok(Object.keys(second.calls.by_step).every((k) => k.startsWith('test-')));
  assert.ok(second.pages.every((p) => p.status === 'resumed'));
  assert.ok(home);
});
