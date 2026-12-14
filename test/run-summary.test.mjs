// What a pipeline session leaves behind: its log, its one summary, and the
// optional shadow and capture files.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { PAGES, ROOT, setup } from './harness.mjs';

const read = (...parts) => readFileSync(path.join(...parts), 'utf8');

function made(t, env = {}) {
  const m = setup(t, { ANTHROPIC_API_KEY: 'stub', ...env });
  const logs = path.join(m.tmp, 'logs');
  const sessions = () => (existsSync(logs) ? readdirSync(logs).sort() : []);
  const summary = (session = sessions()[0]) => JSON.parse(read(logs, session, 'run-summary.json'));
  return { ...m, logs, sessions, summary };
}

test('a complete run leaves one session folder with a log and a summary', (t) => {
  const { run, ok, sessions, summary, logs } = made(t);
  ok(run());
  const [session] = sessions();
  assert.equal(sessions().length, 1);
  assert.deepEqual(readdirSync(path.join(logs, session)).sort(), ['run-summary.json', 'session.log']);
  const s = summary();
  assert.equal(s.schema, 1);
  assert.equal(s.session, session);
  assert.equal(s.command, 'pipeline');
  assert.equal(s.status, 'complete');
  assert.equal(s.exit_code, 0);
  assert.equal(s.resumed_from, null);
  assert.deepEqual(s.run.plugins, ['laravel', 'laravel-nova']);
  assert.equal(s.run.mode, 'advanced');
  assert.equal(s.providers.primary, 'anthropic');
  assert.equal(s.providers.fallback, null);
  assert.ok(s.providers.models.standard.length && s.providers.models.fast.length);
  assert.deepEqual(s.pages.map((p) => p.name).sort(), PAGES);
  assert.ok(s.pages.every((p) => p.bytes > 0 && p.calls === 2 && p.status === 'written'));
  assert.equal(s.tests.length, 1);
  assert.equal(s.findings.unresolved, 0);
  assert.equal(s.calls.tokens_in, s.calls.total, 'the stand-in reports one input token per call');
  assert.ok(s.outputs.drafts.startsWith('drafts/') && s.outputs.log === session);
  assert.match(read(logs, session, 'session.log'), /VERITY COMPLETE/);
});

test('each run is its own session, and a later run never changes an earlier summary', (t) => {
  const { run, ok, sessions, summary, logs } = made(t);
  ok(run());
  const [first] = sessions();
  const before = read(logs, first, 'run-summary.json');
  const log = read(logs, first, 'session.log');
  ok(run());
  assert.equal(sessions().length, 2);
  assert.equal(read(logs, first, 'run-summary.json'), before);
  assert.equal(read(logs, first, 'session.log'), log);
  assert.notEqual(summary(sessions()[1]).session, first);
});

test('a resumed run is a new session that names the first, and run.json lists both', (t) => {
  const { run, ok, drafts, sessions, summary, home } = made(t);
  ok(run());
  ok(run('--resume', drafts()[0]));
  const [first, second] = sessions();
  assert.equal(summary(second).resumed_from, first);
  const slug = readdirSync(path.join(home, 'state', 'output'))[0];
  const record = JSON.parse(read(home, 'state', 'output', slug, drafts()[0], 'run.json'));
  assert.deepEqual(record.sessions, [first, second]);
});

test('every test round keeps its reports and pages, and every fix round its summary', (t) => {
  const { run, home } = made(t, { STUB_REVIEW: 'real' });
  assert.equal(run().status, 2);
  const slug = readdirSync(path.join(home, 'state', 'doc-tests'))[0];
  const runName = readdirSync(path.join(home, 'state', 'doc-tests', slug))[0];
  const base = path.join(home, 'state', 'doc-tests', slug, runName);
  // 4 test rounds and 3 fix rounds: nothing is overwritten.
  for (const n of [1, 2, 3, 4]) {
    for (const name of ['accuracy-report.json', 'completeness-report.json', 'integrity-report.json']) {
      assert.ok(existsSync(path.join(base, `round-${n}`, name)), `round ${n} ${name}`);
    }
    assert.ok(readdirSync(path.join(base, `round-${n}`, 'pages')).includes('Home.md'), `round ${n} pages`);
  }
  for (const n of [1, 2, 3]) assert.ok(existsSync(path.join(base, `round-${n}`, 'fix-summary.json')), `fix ${n}`);
  assert.equal(JSON.parse(read(base, 'round-1', 'accuracy-report.json')).errors, 1);
  // The page as it was before the script added the counts table is kept too.
  assert.ok(readdirSync(path.join(base, 'tidied')).includes('1-Home.md'));
  assert.doesNotMatch(read(base, 'tidied', '1-Home.md'), /\| Page \| Count \|/);
});

test('a run that stops on errors writes a summary saying so', (t) => {
  const { run, sessions, summary } = made(t, { STUB_REVIEW: 'real' });
  assert.equal(run().status, 2);
  const s = summary(sessions()[0]);
  assert.equal(s.status, 'stopped');
  assert.equal(s.exit_code, 2);
  assert.equal(s.findings.unresolved, 1);
  assert.equal(s.fix.rounds, 3);
  assert.equal(s.tests.length, 4);
  assert.equal(s.tests[0].accuracy.errors, 1);
});

test('dropped findings are counted with their reasons', (t) => {
  const { run, ok, summary } = made(t, { STUB_REVIEW: 'withdrawn' });
  ok(run());
  const s = summary();
  assert.equal(s.findings.dropped.total, 1);
  assert.deepEqual(s.findings.dropped.by_reason, { 'takes itself back': 1 });
  assert.equal(s.tests[0].accuracy.errors, 0);
  assert.equal(s.tests[0].accuracy.errors_before_filter, 1);
  assert.equal(s.fix.rounds, 0);
});

test('the summary and the log hold no project text and no project path', (t) => {
  const { repo, run, ok, sessions, logs } = made(t);
  rmSync(path.join(repo, 'routes'), { recursive: true });
  rmSync(path.join(repo, 'composer.json'));
  writeFileSync(path.join(repo, 'main.pl'), '# MARKER-ZEBRA-42\nprint "hi";\n');
  writeFileSync(path.join(repo, 'README.md'), '# Todo\nMARKER-ZEBRA-42 keeps a list.\n');
  ok(run());
  const [session] = sessions();
  for (const file of ['run-summary.json', 'session.log']) {
    const text = read(logs, session, file);
    assert.ok(!text.includes('MARKER-ZEBRA-42'), file);
    assert.ok(!text.includes('print "hi"'), file);
  }
  assert.ok(!read(logs, session, 'run-summary.json').includes(repo), 'no path from the project');
});

test('the summary records the instruction files the run used, with no project text', (t) => {
  const { run, ok, summary, sessions, logs } = made(t);
  ok(run());
  const s = summary();
  assert.match(s.instructions.combined, /^[0-9a-f]{64}$/);
  const names = s.instructions.files.map((f) => f.path);
  assert.ok(names.includes('prompts/doc-writer.md'));
  assert.ok(names.includes('plugins/laravel/manifest.json'));
  assert.ok(names.includes('plugins/laravel-nova/manifest.json'));
  assert.ok(!names.some((n) => /START|AGENTS|CLAUDE|easy-mode|plugins\/perl/.test(n)));
  assert.ok(s.instructions.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)));
  assert.match(read(logs, sessions()[0], 'session.log'), /Instruction files: \d+, combined hash [0-9a-f]{12}/);
});

test('a Laravel run counts the files its scans read and records the limits', (t) => {
  const { repo, run, ok, summary } = made(t);
  writeFileSync(path.join(repo, 'app/Models/User.php'), '<?php\nclass User {}\n');
  writeFileSync(path.join(repo, 'app/Models/Post.php'), '<?php\nclass Post {}\n');
  writeFileSync(path.join(repo, 'database/migrations/2020_01_01_000000_create_posts.php'), '<?php\n');
  writeFileSync(path.join(repo, 'app/Nova/User.php'), '<?php\nclass User {}\n');
  ok(run());
  const s = summary();
  // two models, the route file, one migration and one Nova resource
  assert.equal(s.files.read, 5);
  // composer.json is the one file no plugin reads, and it is counted as not read.
  assert.equal(s.files.not_read, 1);
  assert.equal(s.files.skipped_total, 1);
  assert.deepEqual([s.limits.files, s.limits.file_kb], [200, 100]);
});

test('a file limit is shared by the Laravel and Nova scans, cuts migrations last, and says so', (t) => {
  const { repo, run, ok, summary, home } = made(t, { VERITY_MAX_FILES: '4' });
  writeFileSync(path.join(repo, 'app/Models/User.php'), '<?php\nclass User {}\n');
  writeFileSync(path.join(repo, 'app/Nova/User.php'), '<?php\nclass User {}\n');
  for (const n of [1, 2, 3]) writeFileSync(path.join(repo, `database/migrations/2020_01_0${n}_000000_create_t${n}.php`), '<?php\n');
  // route file, model, Nova resource, then one migration: the limit is 4 for the whole run.
  ok(run());
  const s = summary();
  assert.equal(s.files.read, 4);
  assert.equal(s.files.over_count, 2);
  const slug = readdirSync(path.join(home, 'state', 'output'))[0];
  const runName = readdirSync(path.join(home, 'state', 'output', slug))[0];
  const schema = JSON.parse(read(home, 'state', 'output', slug, runName, 'schema.json'));
  assert.equal(schema.migrations_not_read, 2);
  assert.deepEqual(schema.files_skipped.map((f) => f.reason), ['over the 4 file limit', 'over the 4 file limit']);
  assert.ok(schema.files_skipped[0].path.includes('create_t2') && schema.files_skipped[1].path.includes('create_t3'));
});

test('a Laravel run lists the files its plugins do not cover and the folders it never reads', (t) => {
  const { repo, run, ok, summary, home } = made(t);
  writeFileSync(path.join(repo, 'app/Models/User.php'), '<?php\nclass User {}\n');
  mkdirSync(path.join(repo, 'resources/js'), { recursive: true });
  writeFileSync(path.join(repo, 'resources/js/app.js'), 'let a = 1;\n');
  mkdirSync(path.join(repo, 'vendor/pkg'), { recursive: true });
  writeFileSync(path.join(repo, 'vendor/pkg/x.php'), '<?php\n');
  ok(run());
  const folder = readdirSync(path.join(home, 'drafts'))[0];
  const homePage = read(home, 'drafts', folder, 'Home.md');
  assert.match(homePage, /Not covered by the plugins used \(\d+ files\), by folder:/);
  assert.match(homePage, /- `resources\/`: 1/);
  assert.match(homePage, /- `vendor\/`/);
  const full = read(home, 'drafts', folder, 'Files-Not-Read.md');
  assert.ok(full.includes('| `resources/js/app.js` | not covered by the plugins used |'));
  assert.ok(!full.includes('vendor/pkg/x.php'), 'a third-party folder is named, not searched');
  // The testers never see the list, so it cannot start a fix round.
  assert.equal(summary().fix.rounds, 0);
  // The summary counts the same files the home page lists: composer.json and resources/js/app.js.
  assert.equal(summary().files.not_read, 2);
});

test('files and limits are counted from the scans', (t) => {
  const { repo, run, ok, summary } = made(t);
  rmSync(path.join(repo, 'routes'), { recursive: true });
  rmSync(path.join(repo, 'composer.json'));
  writeFileSync(path.join(repo, 'main.pl'), 'print "hi";\n');
  writeFileSync(path.join(repo, 'backup.sh'), 'echo hi\n');
  writeFileSync(path.join(repo, 'big.pl'), `print "x";\n${'# padding\n'.repeat(12000)}`);
  ok(run());
  const s = summary();
  assert.equal(s.files.read, 1);
  assert.equal(s.files.too_large, 1);
  assert.equal(s.files.over_count, 0);
  assert.equal(s.files.skipped_total, 2, 'the shell script and the large file');
  assert.equal(s.files.not_read, 2);
  assert.deepEqual(s.limits, { files: 200, file_kb: 100, set_in_settings: [] });
});

// ---- shadow mode ----

test('shadow mode saves both integrity results and the LLM result still decides', (t) => {
  const { home, run, ok, sessions, summary } = made(t, { SHADOW_CHECKS: 'true' });
  const result = run();
  ok(result);
  assert.match(result.stdout, /Shadow checks are on/);
  assert.match(result.stdout, /shadow integrity: script 4, LLM 0, both 0, only script 4, only LLM 0/);
  const s = summary();
  assert.equal(s.status, 'complete', 'the script finding decided nothing');
  assert.deepEqual(s.shadow.integrity, { rounds: 1, script_findings: 4, llm_findings: 0, both: 0, only_script: 4, only_llm: 0 });
  const run_id = readdirSync(path.join(home, 'state', 'shadow'))[0];
  const file = JSON.parse(read(home, 'state', 'shadow', run_id, sessions()[0], 'integrity.json'));
  assert.equal(file.check, 'integrity');
  assert.equal(file.session, sessions()[0]);
  assert.equal(file.rounds.length, 1);
  // The stub home page now has a section, so four of the five stub pages lack one.
  assert.equal(file.rounds[0].only_script.length, 4);
  assert.ok(file.rounds[0].only_script.every((f) => f.check === 'required_sections'));
});

test('without SHADOW_CHECKS there is no shadow output', (t) => {
  const { home, run, ok, summary } = made(t);
  ok(run());
  assert.ok(!existsSync(path.join(home, 'state', 'shadow')));
  assert.deepEqual(summary().shadow, {});
});

// ---- capture ----

test('capture saves each prompt and reply, in state/ only, and is off by default', (t) => {
  const on = made(t, { VERITY_CAPTURE: 'true' });
  const result = on.run();
  on.ok(result);
  assert.match(result.stdout, /Capture is on/);
  const run_id = readdirSync(path.join(on.home, 'state', 'capture'))[0];
  const folder = path.join(on.home, 'state', 'capture', run_id, on.sessions()[0]);
  const files = readdirSync(folder).sort();
  assert.equal(files.length, on.summary().calls.total);
  assert.match(files[0], /^001-/);
  const first = JSON.parse(read(folder, files[0]));
  assert.ok(first.request.system && first.request.messages.length && first.response.stop_reason && first.model);
  assert.ok(!JSON.stringify(first).includes('sk-'), 'no key is saved');

  const off = made(t);
  off.ok(off.run());
  assert.ok(!existsSync(path.join(off.home, 'state', 'capture')));
});

// ---- background ----

test('a background run writes into its parent session', async (t) => {
  const preload = `--import=${pathToFileURL(path.join(ROOT, 'test', 'stub-provider.mjs')).href}`;
  const { run, ok, sessions, logs } = made(t, { NODE_OPTIONS: preload });
  const result = run('--background');
  ok(result);
  const [session] = sessions();
  assert.match(result.stdout, /Log : tail -f .*session\.log/);
  const file = path.join(logs, session, 'run-summary.json');
  for (let i = 0; i < 200 && !existsSync(file); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.ok(existsSync(file), 'the child finished and wrote its summary');
  assert.equal(sessions().length, 1, 'parent and child share one session');
  const log = read(logs, session, 'session.log');
  assert.match(log, /Verity running in background/);
  assert.match(log, /VERITY COMPLETE/);
  assert.equal(JSON.parse(read(file)).session, session);
});
