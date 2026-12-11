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
