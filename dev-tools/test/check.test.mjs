import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirtyFiles, parseStatus, run } from '../check.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ok = (stdout) => ({ status: 0, stdout });

// Runs the tool with a fake git and a fake person at the terminal.
async function go(args, git, { answer = '', interactive = true } = {}) {
  const lines = [];
  const asked = [];
  const code = await run(['--repo', REPO, ...args], {
    git, interactive, out: (l) => lines.push(l), ask: async (q) => { asked.push(q); return answer; },
  });
  return { code, text: lines.join('\n'), asked };
}

test('git status lines become a path and a state', () => {
  assert.deepEqual(parseStatus(' M prompts/a.md\n?? plugins/x/prompts/new.md\nA  models.json\n D prompts/old.md\nR  old.md -> prompts/b.md\n'), [
    { path: 'prompts/a.md', state: 'modified' },
    { path: 'plugins/x/prompts/new.md', state: 'untracked' },
    { path: 'models.json', state: 'added' },
    { path: 'prompts/old.md', state: 'deleted' },
    { path: 'prompts/b.md', state: 'renamed' },
  ]);
});

test('only status is asked of git, with the instruction files as the paths', async () => {
  const calls = [];
  await go([], (repo, args) => { calls.push(args); return ok(''); });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['status', '--porcelain', '--']);
  assert.ok(calls[0].includes('models.json') && calls[0].includes('prompts/doc-writer.md'));
  assert.ok(calls[0].some((f) => f.startsWith('plugins/perl/')) && calls[0].some((f) => f.startsWith('plugins/laravel/')), 'every plugin by default');
});

test('--plugins narrows the files, and brings in the plugins they depend on', async () => {
  const calls = [];
  await go(['--plugins', 'laravel-nova'], (repo, args) => { calls.push(args); return ok(''); });
  assert.ok(calls[0].some((f) => f.startsWith('plugins/laravel-nova/')) && calls[0].some((f) => f.startsWith('plugins/laravel/')));
  assert.ok(!calls[0].some((f) => f.startsWith('plugins/perl/')));
});

test('committed files: says so and goes on without asking', async () => {
  const got = await go([], () => ok(''));
  assert.equal(got.code, 0);
  assert.match(got.text, /all committed/);
  assert.equal(got.asked.length, 0);
});

test('dirty files are listed, and Enter or yes goes on', async () => {
  const git = () => ok(' M prompts/doc-writer.md\n?? plugins/perl/prompts/new.md\n');
  for (const answer of ['', 'y', 'Y', 'yes']) {
    const got = await go([], git, { answer });
    assert.equal(got.code, 0, answer);
    assert.match(got.text, /not committed \(2\)/);
    assert.match(got.text, /modified\s+prompts\/doc-writer\.md/);
    assert.match(got.text, /untracked\s+plugins\/perl\/prompts\/new\.md/);
    assert.deepEqual(got.asked, ['Continue? (Y/n) ']);
  }
});

test('n stops with exit 1', async () => {
  for (const answer of ['n', 'N', 'no']) {
    const got = await go([], () => ok(' M prompts/doc-writer.md\n'), { answer });
    assert.equal(got.code, 1, answer);
    assert.match(got.text, /Stopped/);
  }
});

test('with nobody at the terminal it warns and goes on', async () => {
  const got = await go([], () => ok(' M prompts/doc-writer.md\n'), { interactive: false });
  assert.equal(got.code, 0);
  assert.match(got.text, /not committed/);
  assert.equal(got.asked.length, 0);
});

test('no git, or not a repository, is "unknown" and goes on', async () => {
  for (const git of [() => ({ error: new Error('spawn git ENOENT') }), () => ({ status: 128, stdout: '' })]) {
    const got = await go([], git);
    assert.equal(got.code, 0);
    assert.match(got.text, /unknown/);
  }
  assert.deepEqual(dirtyFiles(REPO, ['models.json'], () => ({ status: 128, stdout: '' })), { known: false, files: [] });
});

test('the real git is only asked for status, shown with a fake git on the path', async () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'fakegit-'));
  const log = path.join(bin, 'calls.log');
  const fake = path.join(bin, 'git');
  writeFileSync(fake, `#!/bin/sh\necho "$@" >> '${log}'\nprintf ' M prompts/doc-writer.md\\n'\n`);
  chmodSync(fake, 0o755);
  const prior = process.env.PATH;
  process.env.PATH = `${bin}:${prior}`;
  try {
    const lines = [];
    const code = await run(['--repo', REPO], { interactive: false, out: (l) => lines.push(l) });
    assert.equal(code, 0);
    assert.match(lines.join('\n'), /modified\s+prompts\/doc-writer\.md/);
    const { readFileSync } = await import('node:fs');
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(calls.length, 1);
    assert.match(calls[0], / status --porcelain -- /);
  } finally {
    process.env.PATH = prior;
    rmSync(bin, { recursive: true, force: true });
  }
});
