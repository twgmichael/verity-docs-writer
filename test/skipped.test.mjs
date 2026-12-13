import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSkipped, worthListing } from '../tools/skipped.mjs';

test('does not list dot files, which are never read', () => {
  const list = worthListing([
    { path: '.DS_Store', reason: 'precaution; not source' },
    { path: 'config/.env.local', reason: 'may hold a secret' },
    { path: 'backup.sh', reason: 'not Perl or SQL' },
  ]);
  assert.deepEqual(list.map((e) => e.path), ['backup.sh']);
  assert.ok(!addSkipped('# Home\n', [{ path: '.DS_Store', reason: 'x' }]).includes('Files not read'));
});

import { notReadPage } from '../tools/skipped.mjs';

const ENTRIES = [
  { path: 'config/secrets.php', reason: 'may hold a secret' },
  { path: 'web/app.js', reason: 'JavaScript code, not PHP: only PHP is documented', other: true },
  { path: 'web/more.js', reason: 'JavaScript code, not PHP: only PHP is documented', other: true },
  { path: 'composer.json', reason: 'not covered by the plugins used', other: true },
  { path: '.env', reason: 'x', other: true },
  { path: 'logo.png', reason: 'binary' },
];

test('files held for safety are named; other files are counted by folder with a link to the full list', () => {
  const page = addSkipped('# Home\n\nText\n', ENTRIES, { thirdParty: ['vendor/', 'node_modules/'] });
  assert.match(page, /- `config\/secrets.php`: may hold a secret/);
  assert.match(page, /Not covered by the plugins used \(3 files\), by folder:/);
  assert.match(page, /- `\(top level\)`: 1/);
  assert.match(page, /- `web\/`: 2/);
  assert.match(page, /\[\[Files-Not-Read\]\]/);
  assert.match(page, /- `vendor\/`/);
  // Other files are not named on Home, and dot and binary files are never listed.
  assert.ok(!page.includes('web/app.js') && !page.includes('.env') && !page.includes('logo.png'));
});

test('with nothing to list the home page is unchanged, and a third-party folder alone is enough', () => {
  assert.equal(addSkipped('# Home\n', []), '# Home\n');
  assert.match(addSkipped('# Home\n', [], { thirdParty: ['vendor/'] }), /- `vendor\/`/);
});

test('the full list names every other file, by folder, and nothing else', () => {
  const page = notReadPage(ENTRIES, new Date('2026-12-13T00:00:00Z'));
  assert.match(page, /^# Files Not Read/);
  assert.match(page, /3 files were not read/);
  for (const name of ['web/app.js', 'web/more.js', 'composer.json']) assert.ok(page.includes(`| \`${name}\` |`), name);
  assert.ok(!page.includes('config/secrets.php') && !page.includes('.env') && !page.includes('logo.png'));
  assert.match(page, /## web\//);
  assert.equal(notReadPage([{ path: 'a', reason: 'may hold a secret' }]), null);
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { leftOutFolders } from '../tools/files.mjs';

test('third-party folders are named, not searched, and dot folders are ignored', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'folders-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['vendor/pkg', 'web/node_modules/x', 'src', '.git/vendor']) mkdirSync(path.join(root, dir), { recursive: true });
  writeFileSync(path.join(root, 'src/a.txt'), 'x');
  assert.deepEqual(leftOutFolders(root), ['vendor/', 'web/node_modules/']);
});
