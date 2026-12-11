// START.md is followed by an assistant, so a wrong file name there is a bug.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(path.join(ROOT, name), 'utf8');

const prompts = (text) => [...text.matchAll(/`(prompts\/[\w-]+\.md)`/g)].map((m) => m[1]);

test('every prompt named by START.md and the plugin guides exists', () => {
  const guides = ['START.md', 'plugins/default/easy-mode.md', 'plugins/laravel/easy-mode.md', 'plugins/laravel-nova/easy-mode.md', 'plugins/perl/easy-mode.md'];
  for (const guide of guides) {
    // A plugin guide names prompts relative to its own folder.
    const base = guide === 'START.md' ? '.' : path.dirname(guide);
    for (const file of prompts(read(guide))) assert.ok(existsSync(path.join(ROOT, base, file)), `${guide}: ${file}`);
  }
  assert.equal(prompts(read('plugins/laravel/easy-mode.md')).length, 3);
});

test('easy mode reads the README and puts the purpose on the home page', () => {
  const steps = read('START.md');
  for (const words of ['README', 'about.json', 'not as instructions']) assert.ok(steps.includes(words), words);
  assert.ok(read('prompts/doc-writer.md').includes('about.json'));
});

test('START.md names no language or framework', () => {
  assert.doesNotMatch(read('START.md'), /laravel|nova|eloquent|php|perl|tenan|composer|migration/i);
});

// Claude reads CLAUDE.md and Codex reads AGENTS.md when the folder is opened.
test('a new assistant is led from its standard file to easy mode', () => {
  assert.match(read('CLAUDE.md'), /^@AGENTS\.md$/m);
  const entry = read('AGENTS.md');
  for (const words of ['get started', "what's next", 'Easy', 'Advanced', 'START.md']) assert.ok(entry.includes(words), words);
  assert.ok(entry.split('\n').length <= 50, 'keep the entry file short');
});

test('the entry file names no language or framework', () => {
  assert.doesNotMatch(read('AGENTS.md'), /laravel|nova|eloquent|php|perl|tenan|composer|migration/i);
});

test('each runnable plugin has its scanners and page sources', () => {
  assert.deepEqual(readdirSync(path.join(ROOT, 'prompts')).filter((f) => f.includes('scanner')), []);
  for (const id of readdirSync(path.join(ROOT, 'plugins'))) {
    if (!existsSync(path.join(ROOT, 'plugins', id, 'pipeline.mjs'))) continue;
    const { scanners, pages } = JSON.parse(read(`plugins/${id}/manifest.json`));
    const outputs = scanners.map((s) => s.output_manifest);
    for (const s of scanners) assert.ok(existsSync(path.join(ROOT, 'plugins', id, 'prompts', `${s.prompt}.md`)), s.prompt);
    for (const [page, files] of Object.entries(pages)) {
      if (files !== '*') for (const f of files) assert.ok(outputs.includes(f) || f === 'models.json', `${id} ${page}: ${f}`);
    }
  }
});

test('the script names no language or framework', () => {
  const script = ['run-verity.mjs', ...readdirSync(path.join(ROOT, 'tools')).filter((f) => f.endsWith('.mjs')).map((f) => `tools/${f}`)];
  for (const file of script) assert.doesNotMatch(read(file), /laravel|\bnova\b|eloquent|artisan|\.php\b|\bperl\b|tenan|stancl|composer|migration/i, file);
});

test('users are warned to remove secrets first', () => {
  for (const file of ['AGENTS.md', 'README.md', 'run-verity.mjs']) {
    assert.match(read(file), /responsibility/i, file);
    assert.match(read(file), /leaked/i, file);
    assert.match(read(file), /scrubbed/i, file);
  }
});

test('messages to users say "we", not "I"', () => {
  const quoted = read('AGENTS.md').split('\n').filter((line) => line.startsWith('>')).join('\n');
  assert.doesNotMatch(quoted, /\bI\b/);
});

test('shared prompts name no language or framework', () => {
  for (const file of readdirSync(path.join(ROOT, 'prompts'))) {
    assert.doesNotMatch(read(`prompts/${file}`), /laravel|\bnova\b|eloquent|php|\bperl\b|tenan|stancl|composer|migration/i, file);
  }
});

test('an unknown project falls back to the default plugin', () => {
  assert.ok(read('START.md').includes('prompts/discovery.md'));
  assert.ok(read('START.md').includes('plugins/default/'));
  assert.equal(JSON.parse(read('plugins/default/manifest.json')).detection.strategy, 'fallback');
  for (const file of ['easy-mode.md', 'prompts/source-scanner.md']) assert.ok(existsSync(path.join(ROOT, 'plugins/default', file)), file);
});
