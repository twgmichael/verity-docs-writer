import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertWriteAllowed, openRun, parseRunArgs } from '../tools/run-folders.mjs';

const now = new Date(2030, 0, 2, 3, 4);
function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'runs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, repoPath: path.join(root, 'app.example.test'), slug: 'app-1234', now };
}

test('names the folder from the repo and local time, then adds -2', (t) => {
  const base = setup(t);
  assert.equal(openRun(base).id, 'app.example.test-20300102-0304');
  assert.equal(openRun(base).id, 'app.example.test-20300102-0304-2');
  assert.equal(openRun(base).id, 'app.example.test-20300102-0304-3');
  const record = JSON.parse(readFileSync(path.join(base.root, 'state/output/app-1234/app.example.test-20300102-0304/run.json')));
  assert.equal(record.repo, base.repoPath);
  assert.equal(record.folder, 'app.example.test-20300102-0304');
  assert.equal(record.startedAt, now.toISOString());
});

test('resume returns to the same folder, and only for the same repo', (t) => {
  const base = setup(t);
  const { id } = openRun(base);
  assert.deepEqual(openRun({ ...base, resume: `drafts/${id}/` }), { id, resumed: true });
  assert.throws(() => openRun({ ...base, repoPath: '/other', slug: 'other-1', resume: id }), /different repository/);
  assert.throws(() => openRun({ ...base, resume: 'missing' }), /nothing to resume/);
});

test('--out is refused when it would reuse files or an old scan', (t) => {
  const base = setup(t);
  assert.equal(openRun({ ...base, out: 'mine' }).id, 'mine');
  assert.throws(() => openRun({ ...base, out: 'mine' }), /use --resume/);
  mkdirSync(path.join(base.root, 'drafts', 'full'), { recursive: true });
  writeFileSync(path.join(base.root, 'drafts', 'full', 'Home.md'), 'x');
  assert.throws(() => openRun({ ...base, out: 'full' }), /already has files/);
  for (const bad of ['..', 'a/b', '../x']) assert.throws(() => openRun({ ...base, out: bad }), /not a folder name/, bad);
  assert.ok(!existsSync(path.join(base.root, 'x')));
});

test('writes are limited to the current run', () => {
  const run = { slug: 's', id: 'r1' };
  const root = path.resolve('/work');
  const ok = (p, phase) => assertWriteAllowed(root, p, phase, run);
  assert.equal(ok('drafts/r1/Home.md', 'write'), path.join(root, 'drafts/r1/Home.md'));
  ok('state/doc-tests/s/r1/a.json', 'test');
  ok('state/output/s/r1/a.json', 'discovery');
  for (const [p, phase] of [
    ['drafts/r2/Home.md', 'write'], ['drafts/r1/../r2/Home.md', 'write'], ['drafts/r1/../../.env', 'fix'],
    ['drafts/r10/Home.md', 'write'], ['state/output/s/r1/a.json', 'write'], ['drafts/r1/Home.md', 'other'],
  ]) assert.throws(() => ok(p, phase), /denied/, p);
});

test('reads the run options', () => {
  assert.deepEqual(parseRunArgs(['--repo', 'a', '--out=b']), { repo: 'a', out: 'b', resume: null });
  assert.throws(() => parseRunArgs(['--out']), /needs a value/);
  assert.throws(() => parseRunArgs(['--resume', '--repo', 'a']), /needs a value/);
  assert.throws(() => parseRunArgs(['--out', 'a', '--resume', 'b']), /not both/);
});
