import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tableDefinitions } from '../tools/sql.mjs';

const row = ['alice', '@', 'mail.test'].join('');

test('keeps table definitions and drops every row', () => {
  const dump = [
    '-- dump of the shop',
    'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);',
    `INSERT INTO users VALUES (1, '${row}');`,
    'ALTER TABLE users ADD COLUMN age INTEGER;',
    `COPY users (id, name) FROM stdin;\n1\t${row}\n\\.`,
    `UPDATE users SET name = '${row}';`,
  ].join('\n');
  const kept = tableDefinitions(dump);
  assert.match(kept, /CREATE TABLE users/);
  assert.match(kept, /ALTER TABLE users ADD COLUMN age/);
  assert.ok(!kept.includes(row) && !/INSERT|COPY|UPDATE/.test(kept));
});

test('does not split on a semicolon inside a quote or a comment', () => {
  const kept = tableDefinitions("CREATE TABLE t (a TEXT DEFAULT 'x;y', /* ; */ b INT); -- INSERT INTO t VALUES (1);\nINSERT INTO t VALUES (2);");
  assert.equal(kept, "CREATE TABLE t (a TEXT DEFAULT 'x;y',   b INT);");
});

test('keeps nothing from a file of rows only', () => {
  assert.equal(tableDefinitions(`INSERT INTO t VALUES ('${row}');\n/* CREATE TABLE hidden (a INT); */`), '');
});

test('reads temporary tables and ignores other statements', () => {
  const kept = tableDefinitions('CREATE TEMP TABLE a (x INT); CREATE INDEX i ON a (x); DROP TABLE b;');
  assert.equal(kept, 'CREATE TEMP TABLE a (x INT);');
});
