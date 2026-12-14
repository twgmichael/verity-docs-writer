import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { changedFiles, judge, loadSummaries, pickBaseline, run, whyNotComparable } from '../worse.mjs';

// A finished run summary with the fields the tool reads. Changes override sections.
function summary(session, hash, over = {}) {
  const base = {
    schema: 1, session, command: 'pipeline', status: 'complete', exit_code: 0, resumed_from: null, duration_ms: 60000,
    run: { run: 'r1', slug: 'proj-1', mode: 'advanced', plugins: ['perl'] },
    providers: { primary: 'openai', fallback: null, models: { standard: ['std-1'], fast: ['fast-1'] } },
    instructions: { combined: hash.repeat(64).slice(0, 64), files: [{ path: 'prompts/a.md', sha256: 'a1' }, { path: 'prompts/b.md', sha256: hash }] },
    calls: { total: 17, tokens_in: 1000, tokens_out: 200 },
    pages: [{ name: 'Home.md', bytes: 1000 }, { name: 'Data.md', bytes: 500 }],
    tests: [{ round: 1 }],
    findings: { kept: { errors: 0, warnings: 4 }, dropped: { total: 2 }, unresolved: 0 },
    fix: { rounds: 0 },
    shadow: { integrity: { only_script: 0, only_llm: 0 } },
  };
  return { ...base, ...over };
}

const A = summary('20261212-100000-pipeline-1', 'a');
const B = summary('20261212-110000-pipeline-2', 'b');

test('the baseline is the latest earlier run that is comparable and used different instructions', () => {
  const all = [
    summary('20261212-080000-pipeline-1', 'c'),                                  // eligible, but older
    summary('20261212-090000-pipeline-2', 'd', { run: { slug: 'other' } }),       // another project
    summary('20261212-091000-pipeline-3', 'e', { providers: { primary: 'anthropic', models: { standard: ['std-1'] } } }),
    summary('20261212-092000-pipeline-4', 'f', { providers: { primary: 'openai', models: { standard: ['std-2'] } } }),
    summary('20261212-093000-pipeline-5', 'g', { status: 'stopped' }),
    summary('20261212-094000-pipeline-6', 'h', { resumed_from: 'x' }),
    summary('20261212-095000-pipeline-7', 'b'),                                  // same instructions as the new run
    summary('20261212-099000-pipeline-8', 'i'),                                  // the one we want
    B,
    summary('20261212-120000-pipeline-9', 'j'),                                  // later than the new run
  ];
  assert.equal(pickBaseline(all, B).session, '20261212-099000-pipeline-8');
  assert.equal(pickBaseline([B], B), null);
});

test('a resumed run, or one with no instruction hashes, cannot be compared', () => {
  assert.match(whyNotComparable(summary('s', 'a', { resumed_from: 'x' })), /resumed/);
  assert.match(whyNotComparable(summary('s', 'a', { instructions: null })), /no instruction hashes/);
  assert.match(whyNotComparable(undefined), /no such session/);
  assert.equal(whyNotComparable(A), null);
});

test('changed, added and removed instruction files are listed', () => {
  const now = summary('s', 'b', { instructions: { combined: 'z', files: [{ path: 'prompts/a.md', sha256: 'a2' }, { path: 'prompts/new.md', sha256: 'n' }] } });
  const got = changedFiles(A, now);
  assert.deepEqual(got, { changed: ['prompts/a.md'], added: ['prompts/new.md'], removed: ['prompts/b.md'] });
});

test('no hard signal gives "not worse", even when calls, tokens and fix rounds rise', () => {
  const now = summary('s', 'b', { calls: { total: 40, tokens_in: 9000, tokens_out: 900 }, fix: { rounds: 3 }, tests: [{}, {}, {}] });
  assert.deepEqual(judge(A, now), { verdict: 'not worse', signals: [] });
});

test('each hard signal gives "worse"', () => {
  const cases = {
    'did not complete': { status: 'stopped' },
    'error(s) remain': { findings: { kept: { errors: 0, warnings: 4 }, dropped: { total: 2 }, unresolved: 2 } },
    'is missing': { pages: [{ name: 'Home.md', bytes: 1000 }] },
    'under half its size': { pages: [{ name: 'Home.md', bytes: 400 }, { name: 'Data.md', bytes: 500 }] },
    'agreed before and now differ': { shadow: { integrity: { only_script: 1, only_llm: 0 } } },
    'warnings in the last round rose from 4 to 7': { findings: { kept: { errors: 0, warnings: 7 }, dropped: { total: 2 }, unresolved: 0 } },
    'dropped findings in the last round rose from 2 to 4': { findings: { kept: { errors: 0, warnings: 4 }, dropped: { total: 4 }, unresolved: 0 } },
  };
  for (const [signal, over] of Object.entries(cases)) {
    const result = judge(A, summary('s', 'b', over));
    assert.equal(result.verdict, 'worse', signal);
    assert.ok(result.signals.some((s) => s.includes(signal)), `${signal}: ${result.signals}`);
  }
});

test('a rise of exactly half is not a signal, and a baseline of nothing needs two or more', () => {
  const half = summary('s', 'b', { findings: { kept: { errors: 0, warnings: 6 }, dropped: { total: 2 }, unresolved: 0 } });
  assert.equal(judge(A, half).verdict, 'not worse');
  const clean = summary('c', 'c', { findings: { kept: { errors: 0, warnings: 0 }, dropped: { total: 0 }, unresolved: 0 } });
  const one = summary('s', 'b', { findings: { kept: { errors: 0, warnings: 1 }, dropped: { total: 0 }, unresolved: 0 } });
  const two = summary('s', 'b', { findings: { kept: { errors: 0, warnings: 2 }, dropped: { total: 0 }, unresolved: 0 } });
  assert.equal(judge(clean, one).verdict, 'not worse');
  assert.equal(judge(clean, two).verdict, 'worse');
});

test('integrity is not compared when either run has no shadow result', () => {
  const noShadow = summary('s', 'b', { shadow: {} });
  assert.equal(judge(A, noShadow).verdict, 'not worse');
  assert.equal(judge(noShadow, summary('t', 'c', { shadow: { integrity: { only_script: 2, only_llm: 0 } } })).verdict, 'not worse');
});

// Writes summaries into a logs folder and runs the tool against it.
function logsWith(t, summaries) {
  const logs = mkdtempSync(path.join(tmpdir(), 'worse-'));
  t.after(() => rmSync(logs, { recursive: true, force: true }));
  for (const s of summaries) {
    mkdirSync(path.join(logs, s.session), { recursive: true });
    writeFileSync(path.join(logs, s.session, 'run-summary.json'), JSON.stringify(s));
  }
  mkdirSync(path.join(logs, '20261212-000000-sweep-1'), { recursive: true });
  writeFileSync(path.join(logs, '20261212-000000-sweep-1', 'session.log'), 'a hook session, no summary\n');
  return logs;
}

function cli(logs, args = []) {
  const lines = [];
  const prior = process.env.VERITY_LOG_DIR;
  process.env.VERITY_LOG_DIR = logs;
  try { return { code: run(args, { out: (l) => lines.push(l) }), text: lines.join('\n') }; } finally {
    if (prior === undefined) delete process.env.VERITY_LOG_DIR; else process.env.VERITY_LOG_DIR = prior;
  }
}

test('folders without a summary are ignored', (t) => {
  const logs = logsWith(t, [A, B]);
  assert.deepEqual(loadSummaries(logs).map((s) => s.session), [A.session, B.session]);
});

test('the newest run is checked by default, the verdict file is written, and notes survive a second run', (t) => {
  const logs = logsWith(t, [A, B]);
  const first = cli(logs);
  assert.equal(first.code, 0, first.text);
  const file = path.join(logs, B.session, 'verdict.md');
  assert.match(readFileSync(file, 'utf8'), /Verdict: \*\*not worse\*\*/);
  assert.match(readFileSync(file, 'utf8'), /## Developer notes/);
  assert.match(readFileSync(file, 'utf8'), /`prompts\/b\.md`/);
  writeFileSync(file, `${readFileSync(file, 'utf8')}The pages read better to us.\n`);
  cli(logs);
  assert.match(readFileSync(file, 'utf8'), /The pages read better to us\./);
});

test('a worse run exits 1, and the verdict says why', (t) => {
  const bad = summary('20261212-120000-pipeline-3', 'c', { status: 'stopped' });
  const logs = logsWith(t, [A, bad]);
  const got = cli(logs);
  assert.equal(got.code, 1);
  assert.match(got.text, /did not complete/);
});

test('no baseline, a resumed run and a named session each exit 2 with a plain message', (t) => {
  const only = logsWith(t, [B]);
  assert.match(cli(only).text, /No baseline yet/);
  assert.equal(cli(only).code, 2);

  const resumed = logsWith(t, [A, summary('20261212-120000-pipeline-3', 'c', { resumed_from: A.session })]);
  const got = cli(resumed);
  assert.equal(got.code, 2);
  assert.match(got.text, /resumed session/);

  const logs = logsWith(t, [A, B]);
  assert.equal(cli(logs, ['20261212-110000-pipeline-2']).code, 0);
  assert.match(cli(logs, ['no-such-session']).text, /no such session/);
});

test('a named baseline is used even when it would not have been picked', (t) => {
  const older = summary('20261212-050000-pipeline-1', 'z');
  const logs = logsWith(t, [older, A, B]);
  const got = cli(logs, ['--baseline', older.session]);
  assert.equal(got.code, 0);
  assert.ok(got.text.includes(older.session));
});

test('warnings and dropped findings are compared in the last test round, not added up over rounds', () => {
  const round = (w, d = 0) => ({ accuracy: { warnings: w, dropped: d }, completeness: { warnings: 0, dropped: 0 }, integrity: { warnings: 0, dropped: 0 } });
  const one = summary('o', 'a', { tests: [{ round: 1, ...round(4) }], findings: { kept: { errors: 0, warnings: 4 }, dropped: { total: 0 }, unresolved: 0 } });
  // Four rounds of 4 warnings add up to 16, but the last round has 4.
  const many = summary('m', 'b', {
    tests: [1, 2, 3, 4].map((n) => ({ round: n, ...round(4) })),
    findings: { kept: { errors: 4, warnings: 16 }, dropped: { total: 0 }, unresolved: 0 },
  });
  assert.equal(judge(one, many).verdict, 'not worse');
  const worse = summary('w', 'b', { tests: [{ round: 1, ...round(2) }, { round: 2, ...round(9) }] });
  assert.ok(judge(one, worse).signals.some((s) => s.includes('last round rose from 4 to 9')));
});
