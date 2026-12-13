// The fixes the script makes to the pages the model wrote.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countOf, dropEmptyTables, setCountsTable, stripUnreadList } from '../tools/pages.mjs';
import { addSkipped, splitSkipped, withoutSkipped } from '../tools/skipped.mjs';

const HOME = `# Home

The project in a line.

## What the scan covered

Files read: 7. Files not read: 1.

- Skipped file: \`backup.sh\` (not source)
- Entry points were found

| Page | Count |
| --- | --- |
| [[Components]] | 5 |

---
*Last updated: 2026-12-13 · Generated from source*
`;

test('a list of unread files the model added is taken out, and nothing else', () => {
  const { page, removed } = stripUnreadList(HOME, ['backup.sh']);
  assert.equal(removed, 1);
  assert.ok(!page.includes('backup.sh'));
  assert.ok(page.includes('- Entry points were found'));
  assert.ok(page.includes('Files read: 7. Files not read: 1.'));
});

test('a heading for skipped files goes with its list, up to the next heading', () => {
  const text = '# Home\n\nIntro.\n\n## Files not read\n\n- `a.sh`\n- `b.sh`\n\n## Next\n\nKept.\n';
  const { page } = stripUnreadList(text, ['a.sh', 'b.sh']);
  assert.equal(page, '# Home\n\nIntro.\n\n## Next\n\nKept.\n');
});

test('only a whole file name matches, so a longer or similar name stays', () => {
  const text = '# Home\n\n- `lib/backup.sh.bak` is described\n- `backup.shx` too\n- `old/backup.sh` too\n';
  assert.equal(stripUnreadList(text, ['backup.sh']).removed, 0);
  assert.equal(stripUnreadList(text, ['lib/backup.sh']).removed, 0);
});

test('the list the script adds is left alone, and stripping twice changes nothing', () => {
  const withList = addSkipped(HOME, [{ path: 'backup.sh', reason: 'not source' }]);
  const once = stripUnreadList(withList, ['backup.sh']).page;
  assert.ok(once.includes('## Files not read'), 'the script list stays');
  assert.ok(once.includes('- `backup.sh`: not source'));
  assert.ok(!splitSkipped(once).before.includes('backup.sh') && !splitSkipped(once).after.includes('backup.sh'));
  assert.equal(stripUnreadList(once, ['backup.sh']).page, once);
});

test('the testers get the page without the list the script adds', () => {
  const withList = addSkipped(HOME, [{ path: 'backup.sh', reason: 'not source' }]);
  assert.ok(withList.includes('verity:not-read'));
  const seen = withoutSkipped(withList);
  assert.ok(!seen.includes('verity:not-read') && !seen.includes('## Files not read'));
  assert.equal(withoutSkipped(HOME), HOME);
});

test('a table whose only row says there is nothing to list is dropped', () => {
  const text = '### Database file\n\nIts path.\n\n| Field | Type |\n| --- | --- |\n| No fields listed for the file itself | — |\n\n### Next\n';
  const { page, removed } = dropEmptyTables(text);
  assert.equal(removed, 1);
  assert.equal(page, '### Database file\n\nIts path.\n\n### Next\n');
});

test('a table with real rows, or one row of real data, is kept', () => {
  const real = '| Field | Type |\n| --- | --- |\n| `id` | `INTEGER` |\n';
  assert.equal(dropEmptyTables(real).removed, 0);
  const noneButReal = '| Field | Type |\n| --- | --- |\n| No fields listed | `TEXT` |\n';
  assert.equal(dropEmptyTables(noneButReal).removed, 0);
  const two = '| Field | Type |\n| --- | --- |\n| `id` | `INTEGER` |\n| No fields listed | — |\n';
  assert.equal(dropEmptyTables(two).removed, 0);
});

const ROWS = [['Components', countOf(5, 'component')], ['Data', countOf(1, 'data item')]];

test('the counts table replaces the model\'s table of links', () => {
  const page = setCountsTable(HOME, ROWS);
  assert.ok(page.includes('| [[Components]] | 5 components |'));
  assert.ok(page.includes('| [[Data]] | 1 data item |'));
  assert.ok(!page.includes('| [[Components]] | 5 |'));
  assert.equal((page.match(/\| Page \| Count \|/g) ?? []).length, 1);
});

test('with no table of links, the counts go before the footer', () => {
  const page = setCountsTable('# Home\n\nText.\n\n---\n*Last updated: 2026-12-13 · Generated from source*\n', ROWS);
  assert.match(page, /## Pages\n\n\| Page \| Count \|[\s\S]*\n\n---\n\*Last updated/);
});

test('a table without page links is not mistaken for the counts table', () => {
  const text = '# Home\n\n| Feature | What it does |\n| --- | --- |\n| Tasks | Lists them |\n\n---\n*Last updated: x*\n';
  const page = setCountsTable(text, ROWS);
  assert.ok(page.includes('| Tasks | Lists them |'));
  assert.ok(page.includes('| [[Components]] | 5 components |'));
});

test('the counts are written once: running it again changes nothing', () => {
  const once = setCountsTable(HOME, ROWS);
  assert.equal(setCountsTable(once, ROWS), once);
  assert.equal(setCountsTable(HOME, []), HOME);
});

test('counts say "1 component" and "2 components"', () => {
  assert.equal(countOf(1, 'component'), '1 component');
  assert.equal(countOf(2, 'component'), '2 components');
  assert.equal(countOf(0, 'entry point'), '0 entry points');
});
