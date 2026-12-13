// The instruction files a run uses, and the hashes recorded for them.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hashInstructions, hashText, instructionFiles, pluginsUsed } from '../tools/instructions.mjs';

// A small Verity folder: shared prompts, models.json, and three plugins.
function verity(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'instructions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (rel, text = 'x\n') => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  put('models.json', '{}');
  put('prompts/doc-writer.md');
  put('prompts/doc-fixer.md');
  put('START.md');
  put('AGENTS.md');
  put('CLAUDE.md');
  put('plugins/base/manifest.json', '{"plugin_id":"base"}');
  put('plugins/base/prompts/scan.md');
  put('plugins/base/pages.md');
  put('plugins/base/easy-mode.md');
  put('plugins/addon/manifest.json', '{"plugin_id":"addon","depends_on":["base"]}');
  put('plugins/addon/prompts/scan.md');
  put('plugins/other/manifest.json', '{"plugin_id":"other"}');
  put('plugins/other/prompts/scan.md');
  put('plugins/other/checks.md');
  return { root, put };
}

test('a plugin brings in the plugins it depends on, once each', (t) => {
  const { root } = verity(t);
  assert.deepEqual(pluginsUsed(root, ['addon']), ['addon', 'base']);
  assert.deepEqual(pluginsUsed(root, ['addon', 'base']), ['addon', 'base']);
  assert.deepEqual(pluginsUsed(root, ['other']), ['other']);
});

test('the files are the shared ones and those of the plugins used, and nothing for easy mode', (t) => {
  const { root } = verity(t);
  assert.deepEqual(instructionFiles(root, ['addon']), [
    'models.json',
    'plugins/addon/manifest.json', 'plugins/addon/prompts/scan.md',
    'plugins/base/manifest.json', 'plugins/base/pages.md', 'plugins/base/prompts/scan.md',
    'prompts/doc-fixer.md', 'prompts/doc-writer.md',
  ]);
  const all = instructionFiles(root, ['other']).join(' ');
  assert.ok(!/START|AGENTS|CLAUDE|easy-mode/.test(all));
  assert.ok(!all.includes('plugins/base'), 'a plugin the run did not use is left out');
});

test('line endings do not change a hash, but any other change does', () => {
  assert.equal(hashText('a\r\nb\r\n'), hashText('a\nb\n'));
  assert.notEqual(hashText('a\nb\n'), hashText('a\nb \n'));
});

test('one changed file changes the combined hash, and only a file the run used does', (t) => {
  const { root, put } = verity(t);
  const before = hashInstructions(root, ['addon']);
  put('prompts/doc-writer.md', 'a changed prompt\n');
  const after = hashInstructions(root, ['addon']);
  assert.notEqual(after.combined, before.combined);
  assert.equal(after.files.filter((f, i) => f.sha256 !== before.files[i].sha256).length, 1);

  const kept = hashInstructions(root, ['addon']).combined;
  put('plugins/other/prompts/scan.md', 'changed, but a plugin this run did not use\n');
  put('START.md', 'changed, but only easy mode reads it\n');
  assert.equal(hashInstructions(root, ['addon']).combined, kept);
});

test('a missing file is recorded as missing, not skipped', (t) => {
  const { root } = verity(t);
  rmSync(path.join(root, 'models.json'));
  const result = hashInstructions(root, ['base']);
  assert.deepEqual(result.files.find((f) => f.path === 'models.json'), { path: 'models.json', sha256: null });
  assert.match(result.combined, /^[0-9a-f]{64}$/);
});

test('the real Verity folder lists its prompts and the plugin files', async () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const files = instructionFiles(root, ['laravel-nova']);
  for (const want of ['models.json', 'prompts/doc-writer.md', 'plugins/laravel/manifest.json', 'plugins/laravel-nova/manifest.json']) {
    assert.ok(files.includes(want), want);
  }
  assert.ok(!files.some((f) => f.startsWith('plugins/perl/')));
});
