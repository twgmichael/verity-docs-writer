// What the script settles after the model has written: the README counted as read,
// no list of unread files made up by the model, no empty tables, and the counts on
// the home page taken from the scan results.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from './harness.mjs';

const read = (...parts) => readFileSync(path.join(...parts), 'utf8');

// A small Perl project: one script, a README, and a shell script that is not read.
function perlProject(t) {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const made = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record });
  const { repo, tmp, home } = made;
  rmSync(path.join(repo, 'routes'), { recursive: true });
  rmSync(path.join(repo, 'composer.json'));
  writeFileSync(path.join(repo, 'main.pl'), 'print "hi";\n');
  writeFileSync(path.join(repo, 'README.md'), '# Todo\nKeeps a list.\n');
  writeFileSync(path.join(repo, 'backup.sh'), 'echo hi\n');
  const logs = path.join(tmp, 'logs');
  const summaries = () => readdirSync(logs).sort().map((s) => JSON.parse(read(logs, s, 'run-summary.json')));
  const requests = () => read(record).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const scan = () => {
    const [slug] = readdirSync(path.join(home, 'state', 'output'));
    const [runId] = readdirSync(path.join(home, 'state', 'output', slug));
    return JSON.parse(read(home, 'state', 'output', slug, runId, 'perl.json'));
  };
  return { ...made, summaries, requests, scan, page: (name) => read(home, 'drafts', made.drafts()[0], name) };
}

test('the README counts as read, once, and is not listed as left out', (t) => {
  const { run, ok, summaries, scan, drafts, page, home } = perlProject(t);
  ok(run());
  // main.pl and the README; only the shell script is left out
  const [first] = summaries();
  assert.equal(first.files.read, 2);
  assert.equal(first.files.not_read, 1);
  assert.equal(first.files.skipped_total, 1);
  const manifest = scan();
  assert.equal(manifest.files_read, 2);
  assert.deepEqual(manifest.files_skipped.map((e) => e.path), ['backup.sh']);
  // Files no plugin covers are counted by folder, and the page lists them in full.
  assert.ok(page('Home.md').includes('- `(top level)`: 1') && page('Home.md').includes('[[Files-Not-Read]]'));
  assert.ok(!page('Home.md').includes('backup.sh'));
  const full = readFileSync(path.join(home, 'drafts', drafts()[0], 'Files-Not-Read.md'), 'utf8');
  assert.ok(full.includes('| `backup.sh` | not Perl or SQL |'));
  assert.ok(!full.includes('README.md'));

  // A resumed run does not count it again.
  ok(run('--resume', drafts()[0]));
  const second = summaries()[1];
  assert.equal(second.files.read, 2);
  assert.equal(scan().files_read, 2);
});

test('a project with no counting scan still counts its README as read', (t) => {
  const { repo, run, ok } = setup(t, { ANTHROPIC_API_KEY: 'stub' });
  writeFileSync(path.join(repo, 'README.md'), '# App\nDoes things.\n');
  ok(run());
  const logs = path.join(repo, '..', 'logs');
  const [session] = readdirSync(logs);
  const s = JSON.parse(read(logs, session, 'run-summary.json'));
  assert.equal(s.files.read, 2, 'the route file and the README');
});

test('the home page gets its counts from the scan results', (t) => {
  const { run, ok, page } = perlProject(t);
  ok(run());
  const home = page('Home.md');
  assert.match(home, /\| Page \| Count \|/);
  assert.match(home, /\| \[\[Components\]\] \| 1 component \|/);
});

test('a list of unread files the model wrote, and an empty table, are taken out before the tests', (t) => {
  const { run, ok, drafts, page, home, requests } = perlProject(t);
  ok(run());
  const folder = path.join(home, 'drafts', drafts()[0]);
  writeFileSync(path.join(folder, 'Home.md'), `${page('Home.md').replace('\n## Pages', '\n## Skipped\n\n- Skipped file: `backup.sh` (not source)\n\n## Pages')}`);
  writeFileSync(path.join(folder, 'Components.md'), '# Components\n\n### File\n\n| Field | Type |\n| --- | --- |\n| No fields listed for the file | — |\n');
  const before = requests().length;
  ok(run('--resume', drafts()[0]));
  const middle = page('Home.md').split('<!-- verity:not-read -->')[0] + page('Home.md').split('<!-- /verity:not-read -->').slice(1).join('');
  assert.ok(!middle.includes('Skipped file'), middle);
  assert.ok(page('Home.md').includes('[[Files-Not-Read]]'), 'the script list is there');
  assert.ok(!page('Components.md').includes('No fields listed'));
  const sent = requests().slice(before).map((r) => JSON.stringify(r)).join('\n');
  assert.ok(!sent.includes('Skipped file'), 'the testers never saw the list the model wrote');
});

test('the testers never see the list the script adds', (t) => {
  const { run, ok, drafts, requests } = perlProject(t);
  ok(run());
  const before = requests().length;
  ok(run('--resume', drafts()[0]));
  const sent = requests().slice(before).map((r) => JSON.stringify(r)).join('\n');
  assert.ok(sent.includes('WIKI_PAGES'), 'the tests ran again');
  assert.ok(!sent.includes('## Files not read'));
  assert.ok(!sent.includes('- `backup.sh`: not Perl or SQL'));
});
