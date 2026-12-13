import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { describeShares, languageOf, languageShares, majorLanguage } from '../tools/language.mjs';

function project(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'lang-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

test('code counts by size; templates, markup, styles, data and docs do not', (t) => {
  const root = project(t, {
    'lib/A.pm': 'x'.repeat(800), 'bin/run': '#!/usr/bin/perl\n' + 'x'.repeat(100),
    'bin/tool.sh': 'x'.repeat(100),
    'index.html': 'x'.repeat(5000), 'site.css': 'x'.repeat(5000), 'data.json': 'x'.repeat(5000),
    'README.md': 'x'.repeat(5000), 'q.sql': 'x'.repeat(5000), 'view.tt': 'x'.repeat(5000),
  });
  const shares = languageShares(root);
  assert.equal(majorLanguage(shares), 'Perl');
  assert.deepEqual(shares.map((s) => s.language), ['Perl', 'Shell']);
  assert.equal(describeShares(shares), 'Perl 90%, Shell 10%');
});

test('third-party folders and dot folders are left out', (t) => {
  const root = project(t, { 'app/a.php': 'x'.repeat(100), 'vendor/big.php': 'x'.repeat(9000), 'node_modules/p/i.js': 'x'.repeat(9000), '.hidden/z.py': 'x'.repeat(9000) });
  assert.deepEqual(languageShares(root).map((s) => s.language), ['PHP']);
});

test('Vue and JavaScript count together, and a shebang names an extensionless script', (t) => {
  assert.equal(languageOf('a.vue'), 'JavaScript');
  assert.equal(languageOf('bin/x', '#!/usr/bin/env node'), 'JavaScript');
  assert.equal(languageOf('bin/x', '#!/bin/bash'), 'Shell');
  assert.equal(languageOf('LICENSE', ''), null);
  assert.equal(languageOf('a.unknownext'), null);
});

test('no code at all gives no major language', (t) => {
  const root = project(t, { 'README.md': 'hello' });
  assert.equal(majorLanguage(languageShares(root)), null);
  assert.equal(describeShares([]), '');
});

test('the default scan reads the major language only and lists the rest as not read', async (t) => {
  const root = project(t, {
    'src/a.py': 'print(1)\n'.repeat(200), 'src/b.py': 'print(2)\n'.repeat(100),
    'web/app.js': 'let a = 1;\n'.repeat(10), 'README.md': '# hi',
  });
  const { pickFiles } = await import('../plugins/default/pipeline.mjs');
  const picked = pickFiles(root);
  // The README is not code in any language, so it is still read.
  assert.deepEqual(picked.files.map((f) => f.relPath).sort(), ['README.md', 'src/a.py', 'src/b.py']);
  assert.deepEqual(picked.other.map((o) => o.path), ['web/app.js']);
  assert.match(picked.other[0].reason, /JavaScript code, not Python: only Python is documented/);
});

test('a project of one language leaves nothing out for language', async (t) => {
  const root = project(t, { 'a.go': 'package a\n'.repeat(50), 'go.mod': 'module x' });
  const { pickFiles } = await import('../plugins/default/pipeline.mjs');
  assert.deepEqual(pickFiles(root).other, []);
});
