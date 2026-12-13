import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pickFiles, withoutData } from '../plugins/perl/pipeline.mjs';
import { discover, loadPlugins } from '../tools/discover.mjs';

const plugins = loadPlugins(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins'));
const word = ['pass', 'word'].join('');
const value = ['hunter', 'two'].join('');

function project(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'perl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

const names = (files) => files.map((f) => f.relPath ?? f.path).sort();

test('reads Perl files and lists the rest', (t) => {
  const root = project(t, {
    'lib/Shop/Item.pm': 'package Shop::Item;\n1;\n',
    'cgi-bin/list.cgi': '#!/usr/bin/perl\n',
    'bin/report': '#!/usr/bin/env perl\n',
    'cpanfile': "requires 'DBI';\n",
    'deploy.sh': '#!/bin/sh\n',
  });
  const picked = pickFiles(root);
  assert.deepEqual(names(picked.files), ['bin/report', 'cgi-bin/list.cgi', 'cpanfile', 'lib/Shop/Item.pm']);
  assert.deepEqual(picked.other, [{ path: 'deploy.sh', reason: 'not Perl or SQL', other: true }]);
});

test('reads an SQL dump for its table definitions only', (t) => {
  const row = ['bob', '@', 'mail.test'].join('');
  const root = project(t, {
    'sql/schema.sql': `CREATE TABLE tasks (id INTEGER);\nINSERT INTO tasks VALUES ('${row}');\n`,
    'sql/data.sql': `INSERT INTO tasks VALUES ('${row}');\n`,
  });
  const picked = pickFiles(root);
  assert.deepEqual(names(picked.files), ['sql/schema.sql']);
  assert.deepEqual(picked.skipped.map((f) => f.path), ['sql/data.sql']);
  assert.equal(withoutData('sql/schema.sql', readFileSync(path.join(root, 'sql/schema.sql'), 'utf8')), 'CREATE TABLE tasks (id INTEGER);');
});

test('guides the scanner to leave pragmas out and note switches', () => {
  const prompt = readFileSync(new URL('../plugins/perl/prompts/perl-scanner.md', import.meta.url), 'utf8');
  assert.ok(prompt.includes('Leave out pragmas') && prompt.includes('`switches`'));
});

test('guides the scanner on access, exports and dependencies', () => {
  const prompt = readFileSync(new URL('../plugins/perl/prompts/perl-scanner.md', import.meta.url), 'utf8');
  assert.ok(prompt.includes('one entry for each exported subroutine'));
  assert.ok(prompt.includes('including modules that come with Perl'));
  assert.ok(prompt.includes('none seen') && prompt.includes('Never write `open`'));
  assert.ok(!/sign-in, key, open/.test(prompt));
});

test('page guidance asks for counts only and never "open"', () => {
  for (const id of ['default', 'perl']) {
    const text = readFileSync(new URL(`../plugins/${id}/pages.md`, import.meta.url), 'utf8');
    assert.ok(text.includes('counts only'), id);
    assert.ok(text.includes('never as "open"'), id);
  }
  const defaults = readFileSync(new URL('../plugins/default/prompts/source-scanner.md', import.meta.url), 'utf8');
  assert.ok(defaults.includes('Never write `open`'));
});

test('the writer does not list unread files or name internal files', () => {
  const writer = readFileSync(new URL('../prompts/doc-writer.md', import.meta.url), 'utf8');
  assert.ok(/separately; give\s+counts only/.test(writer) && writer.includes('Never name `about.json`'));
});

test('easy mode asks about limits only when something would be left out', () => {
  for (const id of ['default', 'perl']) {
    const text = readFileSync(new URL(`../plugins/${id}/easy-mode.md`, import.meta.url), 'utf8');
    assert.ok(text.includes('would leave nothing out, say so and go ahead'), id);
  }
});

test('holds back the Perl forms of a credential', (t) => {
  const forms = [
    `my $db_pass = '${value}';`,
    `$config{secret} = "${value}";`,
    `my %mail = ( AuthPass => '${value}' );`,
    `my $dbh = DBI->connect($dsn, 'app', '${value}');`,
  ];
  const root = project(t, {
    ...Object.fromEntries(forms.map((line, i) => [`held${i}.pl`, line])),
    'ok.pl': `my $${word} = param('${word}');\nmy $dbh = DBI->connect($dsn, $user, $pw);\n`,
  });
  const picked = pickFiles(root);
  assert.deepEqual(names(picked.files), ['ok.pl']);
  assert.equal(picked.skipped.length, forms.length);
});

test('leaves out data after __END__ and keeps its documentation', () => {
  const text = 'print 1;\n__END__\nrow one\n=head1 NAME\nShop\n=cut\nrow two\n';
  assert.equal(withoutData('a.pl', text), 'print 1;\n=head1 NAME\nShop');
});

test('chooses Perl for a Perl project, and not beside a framework', (t) => {
  const ids = (root) => discover(root, plugins).plugins.map((p) => p.id);
  assert.deepEqual(ids(project(t, { 'a.pl': '1;\n' })), ['perl']);
  const mixed = project(t, { 'a.pl': '1;\n', artisan: '', 'composer.json': '{"require":{"laravel/framework":"*"}}' });
  assert.deepEqual(ids(mixed), ['laravel']);
});
