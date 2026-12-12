// The git hooks and their installer, run without touching a git repository: the
// hooks run from this folder with their logs in a temporary one, and the
// installer gets a stand-in for the two git questions it asks.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = ['commit-msg', 'pre-commit', 'pre-push', 'prepare-commit-msg'];

// Every hook setting is forced off, so a developer's own .env cannot make these
// tests scan the repository or run the suite inside itself.
const envFor = (extra) => {
  const { VERITY_SESSION: _s, ...rest } = process.env;
  const off = Object.fromEntries(['SWEEP_ON_COMMIT', 'SWEEP_ON_PUSH', 'LOCAL_TESTING_ON_COMMIT', 'LOCAL_TESTING_ON_PUSH'].map((k) => [k, 'false']));
  return { ...rest, ...off, ...extra };
};

const tmp = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hooks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('every hook is marked as Verity\'s own', () => {
  for (const hook of HOOKS) assert.match(readFileSync(path.join(ROOT, 'githooks', hook), 'utf8'), /^# verity-docs-writer hook$/m, hook);
});

test('the hooks that log start one session before any command', () => {
  for (const hook of ['commit-msg', 'pre-commit', 'pre-push']) {
    const lines = readFileSync(path.join(ROOT, 'githooks', hook), 'utf8').split('\n');
    const session = lines.findIndex((l) => l.includes('tools/session.mjs'));
    const first = lines.findIndex((l) => /^node tools\//.test(l));
    assert.ok(session > -1 && session < first, hook);
  }
});

test('commands in one hook share one session log', (t) => {
  const logs = tmp(t);
  const message = path.join(logs, 'message.txt');
  writeFileSync(message, 'Test\n\nSigned-off-by: Pat Example <pat@example.com>\n');

  const commit = spawnSync('sh', ['githooks/commit-msg', message], { cwd: ROOT, encoding: 'utf8', env: envFor({ VERITY_LOG_DIR: logs }) });
  assert.equal(commit.status, 0, commit.stderr);
  const pre = spawnSync('sh', ['githooks/pre-commit'], { cwd: ROOT, encoding: 'utf8', env: envFor({ VERITY_LOG_DIR: logs }) });
  assert.equal(pre.status, 0, pre.stderr);

  const sessions = readdirSync(logs).filter((f) => existsSync(path.join(logs, f, 'session.log'))).sort();
  assert.equal(sessions.length, 2, 'one session for each hook run');
  assert.match(sessions[0], /-commit-msg-\d+$/);
  assert.match(sessions[1], /-pre-commit-\d+$/);
  const commitLog = readFileSync(path.join(logs, sessions[0], 'session.log'), 'utf8');
  assert.match(commitLog, / check-dco\[\d+\] INFO start:/);
  assert.match(commitLog, / sweep\[\d+\] INFO start:/);
  const preLog = readFileSync(path.join(logs, sessions[1], 'session.log'), 'utf8');
  assert.match(preLog, / sweep\[\d+\] INFO sweep: off/);
  assert.match(preLog, / hook-tests\[\d+\] INFO tests: off/);
});

test('the installer updates Verity\'s own older hooks and leaves foreign ones alone', (t) => {
  const dir = tmp(t);
  const dest = path.join(dir, 'hooks');
  mkdirSync(dest);
  writeFileSync(path.join(dest, 'commit-msg'), '#!/bin/sh\nnode tools/check-dco.mjs --message "$1"\n');
  writeFileSync(path.join(dest, 'pre-commit'), '#!/bin/sh\necho my own hook\n');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const fake = path.join(bin, 'git');
  writeFileSync(fake, `#!/bin/sh\ncase "$*" in\n  "rev-parse --show-toplevel") echo "${ROOT}" ;;\n  "rev-parse --git-path hooks") echo "${dest}" ;;\nesac\n`);
  chmodSync(fake, 0o755);

  const run = spawnSync('sh', ['tools/install-hooks.sh'], { cwd: ROOT, encoding: 'utf8', env: envFor({ PATH: `${bin}:${process.env.PATH}` }) });
  assert.equal(run.status, 1, 'a hook was skipped');
  assert.match(run.stdout, /Updated: .*commit-msg/);
  assert.match(run.stderr, /Skipped: .*pre-commit/);
  assert.equal(readFileSync(path.join(dest, 'commit-msg'), 'utf8'), readFileSync(path.join(ROOT, 'githooks', 'commit-msg'), 'utf8'));
  assert.equal(readFileSync(path.join(dest, 'pre-commit'), 'utf8'), '#!/bin/sh\necho my own hook\n');
  for (const hook of ['pre-push', 'prepare-commit-msg']) assert.ok(existsSync(path.join(dest, hook)), hook);
});
