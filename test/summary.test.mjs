import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createSummary } from '../tools/summary.mjs';
import { checkIntegrity, compareFindings } from '../tools/check-integrity.mjs';
import { compareSummaries, load } from '../tools/compare-runs.mjs';

function made(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'summary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, summary: createSummary({ session: 'sess-1', dir }), file: path.join(dir, 'run-summary.json') };
}

const call = (label, usage = { input_tokens: 10, output_tokens: 5 }, extra = {}) => ({ type: 'call', label, tier: 'fast', model: 'm1', usage, ms: 7, ...extra });

test('the summary is written once, whole, and never replaced', (t) => {
  const { summary, file, dir } = made(t);
  summary.complete();
  assert.equal(summary.finish(0), file);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).status, 'complete');
  assert.ok(!existsSync(`${file}.tmp`));
  const second = createSummary({ session: 'sess-2', dir });
  assert.equal(second.finish(0), null);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).session, 'sess-1');
});

test('status says how the run ended', (t) => {
  const statusFor = (code, completed) => {
    const { summary } = made(t);
    if (completed) summary.complete();
    summary.finish(code);
    return summary.data.status;
  };
  assert.equal(statusFor(0, true), 'complete');
  assert.equal(statusFor(0, false), 'stopped');
  assert.equal(statusFor(2, false), 'stopped');
  assert.equal(statusFor(130, false), 'stopped');
  assert.equal(statusFor(143, false), 'stopped');
  assert.equal(statusFor(1, false), 'failed');
});

test('calls and tokens are counted by step, and missing tokens are null, not zero', (t) => {
  const { summary } = made(t);
  summary.enter('scan');
  summary.event(call('perl-scanner.md [batch 1 of 2]'));
  summary.event(call('perl-scanner.md [batch 2 of 2]'));
  summary.enter('write', { page: 'Home.md' });
  summary.event(call('doc-writer:some-project:Home.md', null));
  summary.enter('test', { round: 2 });
  summary.event(call('accuracy-reviewer.md'));
  summary.finish(0);
  const { calls } = summary.data;
  assert.equal(calls.total, 4);
  assert.equal(calls.tokens_in, 30);
  assert.deepEqual(Object.keys(calls.by_step), ['scan:perl-scanner.md', 'write:Home.md', 'test-2:accuracy-reviewer.md']);
  assert.equal(calls.by_step['scan:perl-scanner.md'].calls, 2);
  assert.equal(calls.by_step['scan:perl-scanner.md'].tokens_in, 20);
  assert.equal(calls.by_step['write:Home.md'].tokens_in, null);
  assert.equal(calls.by_step['write:Home.md'].tokens_out, null);
  assert.ok(!JSON.stringify(summary.data).includes('some-project'), 'step names carry no project name');
});

test('retries, failures, fallbacks and models are counted', (t) => {
  const { summary } = made(t);
  summary.event({ type: 'failure', label: 'a.md' });
  summary.event({ type: 'retry', label: 'a.md' });
  summary.event({ type: 'fallback', label: 'a.md', from: 'anthropic', to: 'openai' });
  summary.event(call('a.md'));
  summary.event(call('a.md', null, { tier: 'standard', model: 'm2' }));
  const p = summary.data.providers;
  assert.deepEqual([p.retries, p.failures, p.fallbacks_used], [1, 1, 1]);
  assert.deepEqual(p.models, { fast: ['m1'], standard: ['m2'] });
});

test('test rounds, dropped findings and fix rounds add up', (t) => {
  const { summary } = made(t);
  summary.addTestRound(1, {
    accuracy: { errors: 2, warnings: 1, errors_before_filter: 3, dropped: 1, dropped_reasons: { 'takes itself back': 1 } },
    integrity: { errors: 0, warnings: 0, errors_before_filter: 0, dropped: 0, dropped_reasons: {} },
  });
  summary.addFixRound([{ status: 'fixed' }, { status: 'skipped' }, { status: 'failed' }]);
  summary.setUnresolved(1);
  const { findings, fix } = summary.data;
  assert.deepEqual(findings.kept, { errors: 2, warnings: 1 });
  assert.deepEqual(findings.dropped, { total: 1, by_reason: { 'takes itself back': 1 } });
  assert.equal(findings.by_check.accuracy.errors, 2);
  assert.equal(findings.by_source.llm, 3);
  assert.equal(findings.unresolved, 1);
  assert.deepEqual(fix, { rounds: 1, fixed: 1, skipped: 1, failed: 1, left: 1 });
});

test('resumed_from sits at the top, not in the run section', (t) => {
  const { summary } = made(t);
  summary.setRun({ run: 'r1', resumed_from: 'sess-0' });
  assert.equal(summary.data.resumed_from, 'sess-0');
  assert.equal(summary.data.run.run, 'r1');
  assert.ok(!('resumed_from' in summary.data.run));
});

// ---- the integrity check by script, and the comparison ----

const fence = '```';
const page = (...lines) => lines.join('\n');

test('script integrity check: links, sections, tags and Mermaid blocks', () => {
  const pages = {
    'Home.md': page('# Home', '## Pages', '[[Other]] and [[Missing-Page]] and [[Other.md]]', `${fence}`, 'no tag', `${fence}`, `${fence}js`, 'x', `${fence}`),
    'Other.md': page('# Other', 'no sections here', '`[[not-a-link]]`', `${fence}`, '[[also-not-a-link]]', `${fence}`),
    'Diagram.md': page('# D', '## Er', `${fence}mermaid`, 'a --> b', `${fence}`, `${fence}mermaid`, 'erDiagram', 'A ||--o{ B : has', `${fence}`),
  };
  const report = checkIntegrity(pages);
  const found = report.findings.map((f) => `${f.severity} ${f.page} ${f.check}${f.subject ? ` ${f.subject}` : ''}`);
  assert.deepEqual(found.sort(), [
    'ERROR Diagram.md mermaid_syntax',
    'ERROR Home.md internal_links Missing-Page',
    'ERROR Other.md required_sections',
    'WARNING Home.md code_block_language',
    'WARNING Other.md code_block_language',
  ]);
  assert.equal(report.errors, 3);
  assert.equal(report.warnings, 2);
  assert.equal(report.pages_reviewed, 3);
});

test('script integrity check passes a good page', () => {
  const report = checkIntegrity({ 'Home.md': page('# Home', '## Pages', '[[Home]]', `${fence}json`, '{}', `${fence}`), });
  assert.deepEqual(report.findings, []);
});

test('comparison pairs what both found and lists the rest', () => {
  const script = { findings: [
    { severity: 'ERROR', page: 'Home.md', check: 'internal_links', subject: 'Missing' },
    { severity: 'ERROR', page: 'Home.md', check: 'required_sections' },
    { severity: 'WARNING', page: 'A.md', check: 'code_block_language' },
  ] };
  const llm = { findings: [
    { severity: 'ERROR', page: 'Home.md', check: 'internal links', detail: '[[Missing]] is not a page' },
    { severity: 'ERROR', page: 'B.md', check: 'mermaid diagram', detail: 'no type' },
  ] };
  const diff = compareFindings(script, llm);
  assert.equal(diff.both.length, 1);
  assert.deepEqual(diff.only_script.map((f) => f.check), ['required_sections', 'code_block_language']);
  assert.deepEqual(diff.only_llm.map((f) => f.page), ['B.md']);
  assert.deepEqual([diff.script, diff.llm], [3, 2]);
});

test('a link finding is paired only with the LLM finding for the same link', () => {
  const diff = compareFindings(
    { findings: [{ severity: 'ERROR', page: 'Home.md', check: 'internal_links', subject: 'One' }] },
    { findings: [{ severity: 'ERROR', page: 'Home.md', check: 'internal_links', detail: '[[Two]] is not a page' }] },
  );
  assert.equal(diff.both.length, 0);
});

// ---- comparing runs ----

const base = () => ({
  status: 'complete', calls: { total: 14, tokens_in: 100, tokens_out: 50, by_step: { 'write:Home.md': { calls: 2 }, 'test-1:accuracy-reviewer.md': { calls: 1 } } },
  providers: { retries: 0, failures: 0, fallbacks_used: 0 }, files: { read: 7, not_read: 1 },
  findings: { kept: { errors: 0, warnings: 4 }, dropped: { total: 0 }, unresolved: 0 }, fix: { rounds: 0 }, tests: [{}],
  pages: [{ name: 'Home.md', bytes: 100 }],
});

test('compare-runs prints what differs and says when two runs match', () => {
  assert.deepEqual(compareSummaries(base(), base()), []);
  const b = base();
  b.calls.total = 6;
  b.calls.by_step['write:Home.md'].calls = 1;
  delete b.calls.by_step['test-1:accuracy-reviewer.md'];
  b.calls.by_step['test-1:integrity-checker.md'] = { calls: 1 };
  b.pages[0].bytes = 120;
  b.files.read = null;
  const lines = compareSummaries(base(), b);
  assert.ok(lines.includes('calls: 14 -> 6'));
  assert.ok(lines.includes('step write:Home.md calls: 2 -> 1'));
  assert.ok(lines.includes('step test-1:accuracy-reviewer.md: only in the first run (1 call(s))'));
  assert.ok(lines.includes('step test-1:integrity-checker.md: only in the second run (1 call(s))'));
  assert.ok(lines.includes('page Home.md bytes: 100 -> 120'));
  assert.ok(lines.includes('files read: 7 -> unknown'));
});

test('compare-runs reads a file or a session folder', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'compare-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'run-summary.json'), JSON.stringify(base()));
  assert.equal(load(dir).status, 'complete');
  assert.equal(load(path.join(dir, 'run-summary.json')).calls.total, 14);
});
