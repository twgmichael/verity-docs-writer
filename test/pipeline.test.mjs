// Runs the whole pipeline against the stub provider, in a throwaway copy of this
// folder so no drafts or state land in the real one.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = ['Database-Schema.md', 'Home.md', 'Models.md', 'Nova-Resources.md', 'Routes.md'];

function setupRun(home, repo, providerEnv, ...args) {
  const preload = pathToFileURL(path.join(ROOT, 'test', 'stub-provider.mjs')).href;
  // Blank every provider setting so nothing from the developer's shell leaks in.
  const blank = Object.fromEntries(['STUB_REJECT', 'STUB_RECORD', 'STUB_REVIEW', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'LLM_PRIMARY_PROVIDER', 'LLM_FALLBACK_PROVIDER', 'ANTHROPIC_MODEL', 'OPENAI_MODEL', 'VERITY_MAX_FILES', 'VERITY_MAX_FILE_KB'].map((k) => [k, '']));
  return spawnSync(process.execPath,
    ['--import', preload, 'run-verity.mjs', '--repo', repo, ...args],
    { cwd: home, encoding: 'utf8', timeout: 60000, env: { ...process.env, ...blank, ...providerEnv, VERITY_LOG_DIR: path.join(home, '..', 'logs') } });
}

// A copy of Verity and a minimal Laravel project, both thrown away afterwards.
function setup(t, providerEnv = { ANTHROPIC_API_KEY: 'stub' }) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'pipeline-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'verity');
  for (const item of ['run-verity.mjs', 'models.json', 'package.json', 'prompts', 'plugins', 'tools']) {
    cpSync(path.join(ROOT, item), path.join(home, item), { recursive: true });
  }
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(home, 'node_modules'), 'dir');

  const repo = path.join(tmp, 'app.example.test');
  for (const dir of ['app/Nova', 'app/Models', 'routes', 'database/migrations']) {
    mkdirSync(path.join(repo, dir), { recursive: true });
  }
  writeFileSync(path.join(repo, 'routes', 'web.php'), '<?php\n');
  writeFileSync(path.join(repo, 'composer.json'), '{"require":{"laravel/framework":"*","laravel/nova":"*"}}');

  const run = (...args) => setupRun(home, repo, providerEnv, ...args);
  const drafts = () => readdirSync(path.join(home, 'drafts')).sort();
  const ok = (result) => assert.equal(result.status, 0, result.stdout + result.stderr);
  return { tmp, repo, home, run, drafts, ok };
}

function assertPages(home, folder) {
  assert.deepEqual(readdirSync(path.join(home, 'drafts', folder)).sort(), PAGES);
  for (const page of PAGES) assert.equal(readFileSync(path.join(home, 'drafts', folder, page), 'utf8'), '# Stub page\n');
}

// Regression: only routes/central and routes/tenant were read, so a standard
// Laravel app was documented with no routes.
test('sends every route file to the route scanner', (t) => {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const { repo, run, ok } = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record });
  mkdirSync(path.join(repo, 'routes', 'admin'));
  for (const name of ['api.php', 'tenant.php', 'admin/panel.php']) writeFileSync(path.join(repo, 'routes', name), '<?php\n');
  ok(run());

  const message = readFileSync(record, 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line).messages[0].content)
    .find((c) => typeof c === 'string' && c.includes('=== CENTRAL ROUTES ==='));
  const [central, tenant] = message.split('=== TENANT ROUTES ===');
  for (const name of ['web.php', 'api.php', 'admin/panel.php']) assert.ok(central.includes(`FILE: routes/${name}`), name);
  assert.ok(tenant.includes('FILE: routes/tenant.php'));
  assert.ok(!central.includes('routes/tenant.php'));
});

test('gives the writer and testers the plugin guidance', (t) => {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const { run, ok } = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record });
  ok(run());
  const sent = readFileSync(record, 'utf8');
  assert.ok(sent.includes('PAGE_SPECS:') && sent.includes('# Laravel Nova: page guidance'));
  assert.ok(sent.includes('PLUGIN_CHECKS:') && sent.includes('# Laravel: test guidance'));
});

test('leaves out Nova when the project does not use it', (t) => {
  const { repo, home, run, drafts, ok } = setup(t);
  writeFileSync(path.join(repo, 'composer.json'), '{"require":{"laravel/framework":"*"}}');
  ok(run());
  assert.deepEqual(readdirSync(path.join(home, 'drafts', drafts()[0])).sort(), PAGES.filter((p) => p !== 'Nova-Resources.md'));
});

test('documents an unknown project with the default plugin, sending no secrets', (t) => {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const { repo, home, run, drafts, ok } = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record });
  rmSync(repo, { recursive: true });
  mkdirSync(path.join(repo, 'node_modules'), { recursive: true });
  writeFileSync(path.join(repo, 'main.zz'), 'visible-source');
  writeFileSync(path.join(repo, '.env'), 'hidden-env');
  writeFileSync(path.join(repo, 'server.pem'), 'hidden-pem');
  writeFileSync(path.join(repo, 'conf.zz'), `hidden-conf ${['pass', 'word'].join('')} = "${'x'.repeat(12)}"`);
  writeFileSync(path.join(repo, 'node_modules', 'dep.zz'), 'hidden-dependency');
  const result = run();
  ok(result);
  assert.match(result.stdout, /Plugins: default/);
  assert.deepEqual(readdirSync(path.join(home, 'drafts', drafts()[0])).sort(), ['Components.md', 'Home.md']);
  const sent = readFileSync(record, 'utf8');
  assert.ok(sent.includes('visible-source'));
  for (const word of ['hidden-env', 'hidden-pem', 'hidden-conf', 'hidden-dependency']) assert.ok(!sent.includes(word), word);
});

test('runs on OpenAI alone', (t) => {
  const { home, run, drafts, ok } = setup(t, { OPENAI_API_KEY: 'stub' });
  const result = run();
  ok(result);
  assert.match(result.stdout, /Providers: openai\n/);
  assert.match(result.stdout, /request: openai model=gpt-/);
  assertPages(home, drafts()[0]);
});

test('uses the fallback when the primary refuses', (t) => {
  for (const [primary, fallback] of [['anthropic', 'openai'], ['openai', 'anthropic']]) {
    const { home, run, drafts, ok } = setup(t, {
      ANTHROPIC_API_KEY: 'stub', OPENAI_API_KEY: 'stub', STUB_REJECT: primary,
      LLM_PRIMARY_PROVIDER: primary, LLM_FALLBACK_PROVIDER: fallback,
    });
    const result = run();
    ok(result);
    assert.ok(result.stderr.includes(`falling back from ${primary} to ${fallback}`));
    // A refused key is not tried again.
    assert.equal(result.stderr.split(`failed: ${primary}`).length - 1, 1);
    assertPages(home, drafts()[0]);
  }
});

test('each run gets its own folders, and --resume returns to one', (t) => {
  const { home, run, drafts, ok } = setup(t);

  ok(run());
  ok(run());
  const [first, second] = drafts();
  assert.match(first, /^app\.example\.test-\d{8}-\d{4}$/);
  assert.notEqual(first, second);
  assert.deepEqual(readdirSync(path.join(home, 'drafts', first)).sort(), PAGES);
  const [slug] = readdirSync(path.join(home, 'state', 'output'));
  assert.deepEqual(readdirSync(path.join(home, 'state', 'output', slug)).sort(), [first, second]);
  assert.deepEqual(readdirSync(path.join(home, 'state', 'doc-tests', slug)).sort(), [first, second]);

  // A resumed run keeps finished work and redoes what is missing.
  rmSync(path.join(home, 'drafts', first, 'Routes.md'));
  rmSync(path.join(home, 'state', 'output', slug, first, 'checkpoints'), { recursive: true });
  writeFileSync(path.join(home, 'drafts', first, 'Home.md'), 'kept');
  ok(run('--resume', first));
  assert.equal(drafts().length, 2);
  assert.equal(readFileSync(path.join(home, 'drafts', first, 'Home.md'), 'utf8'), 'kept');
  assert.equal(readFileSync(path.join(home, 'drafts', first, 'Routes.md'), 'utf8'), '# Stub page\n');

  const refused = run('--out', first);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already has files/);
  ok(run('--out', 'named'));
  assert.deepEqual(readdirSync(path.join(home, 'drafts', 'named')).sort(), PAGES);
});

test('keeps the safe limits unattended, and --resume reads only what is left', (t) => {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const env = { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record, VERITY_MAX_FILES: '1' };
  const { repo, home, run, drafts, ok } = setup(t, env);
  rmSync(repo, { recursive: true });
  mkdirSync(repo);
  writeFileSync(path.join(repo, 'first.zz'), 'marker-first');
  writeFileSync(path.join(repo, 'second.zz'), 'marker-second');
  const scans = () => readFileSync(record, 'utf8').split('\n').filter((l) => l.includes('=== FILE:'));

  const result = run();
  ok(result);
  assert.match(result.stdout, /Safety limits: up to 1 files, 100 KB per file/);
  assert.match(result.stdout, /Files not read  : 1/);
  assert.equal(scans().length, 1);

  const [folder] = drafts();
  writeFileSync(path.join(home, 'drafts', folder, 'Home.md'), 'edited-by-hand');
  env.VERITY_MAX_FILES = 'all';
  const more = setupRun(home, repo, env, '--resume', folder);
  ok(more);
  assert.equal(scans().length, 2);
  assert.ok(scans()[1].includes('marker-second') && !scans()[1].includes('marker-first'));
  const aside = readdirSync(path.join(home, 'drafts', folder)).find((n) => n.startsWith('before-resume-'));
  assert.equal(readFileSync(path.join(home, 'drafts', folder, aside, 'Home.md'), 'utf8'), 'edited-by-hand');
});

test('the Laravel scans hold back files with secrets', (t) => {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const { repo, home, run, drafts, ok } = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record });
  const secret = (marker) => `<?php // ${marker}\n$a = ['${['pass', 'word'].join('')}' => '${'x'.repeat(12)}'];\n`;
  const files = {
    'app/Models/User.php': 'held-model', 'app/Nova/User.php': 'held-nova', 'routes/api.php': 'held-route',
    'database/migrations/2020_01_01_000000_seed.php': 'held-migration', 'bootstrap/app.php': 'held-middleware',
  };
  for (const [file, marker] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), secret(marker));
  }
  writeFileSync(path.join(repo, 'app', 'Models', 'Post.php'), '<?php // sent-model\n');
  const result = run();
  ok(result);
  const sent = readFileSync(record, 'utf8');
  assert.ok(sent.includes('sent-model'));
  const [folder] = drafts();
  const homePage = readFileSync(path.join(home, 'drafts', folder, 'Home.md'), 'utf8');
  const upFront = result.stdout.slice(0, result.stdout.indexOf('Phase 2'));
  for (const [file, marker] of Object.entries(files)) {
    assert.ok(!sent.includes(marker), marker);
    assert.ok(upFront.includes(file), file);
    assert.ok(homePage.includes(`\`${file}\``), file);
  }
  assert.ok(homePage.startsWith('# Stub page\n') && homePage.includes('## Files not read'));
});

test('documents a Perl project without sending data or secrets', (t) => {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const { repo, home, run, drafts, ok } = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record });
  rmSync(path.join(repo, 'composer.json'));
  rmSync(path.join(repo, 'routes'), { recursive: true });
  writeFileSync(path.join(repo, 'index.cgi'), '#!/usr/bin/perl\nprint "kept";\n__DATA__\nprivate-row\n');
  writeFileSync(path.join(repo, 'db.pl'), ['my $db_pa', "ss = 'hunter", "two';\n"].join(''));
  writeFileSync(path.join(repo, 'schema.sql'), "CREATE TABLE tasks (id INTEGER);\nINSERT INTO tasks VALUES ('row-of-data');\n");
  ok(run());

  const sent = readFileSync(record, 'utf8');
  assert.ok(sent.includes('# Perl Scanner') && sent.includes('print \\"kept\\"'));
  assert.ok(sent.includes('CREATE TABLE tasks'));
  assert.ok(!sent.includes('private-row') && !sent.includes('huntertwo') && !sent.includes('row-of-data'));
  assert.ok(readdirSync(path.join(home, 'drafts', drafts()[0])).includes('Components.md'));
});

const requests = (record) => readFileSync(record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sentText = (record) => JSON.stringify(requests(record));

function perlProject(t, readme) {
  const record = path.join(mkdtempSync(path.join(tmpdir(), 'record-')), 'requests.jsonl');
  t.after(() => rmSync(path.dirname(record), { recursive: true, force: true }));
  const made = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_RECORD: record });
  rmSync(path.join(made.repo, 'composer.json'));
  rmSync(path.join(made.repo, 'routes'), { recursive: true });
  writeFileSync(path.join(made.repo, 'main.pl'), 'print "hi";\n');
  if (readme !== undefined) writeFileSync(path.join(made.repo, 'README.md'), readme);
  return { ...made, record };
}

test('advanced mode reads the README for the purpose and does not list it as unread', (t) => {
  const { home, drafts, run, ok, record } = perlProject(t, '# Todo\nKeeps a list of chores for one household.\n');
  ok(run());
  assert.ok(sentText(record).includes('Keeps a list of chores'));
  const folder = readdirSync(path.join(home, 'state', 'output')).map((n) => path.join(home, 'state', 'output', n))[0];
  const about = JSON.parse(readFileSync(path.join(folder, readdirSync(folder)[0], 'about.json'), 'utf8'));
  assert.equal(about.file, 'README.md');
  const home_md = path.join(home, 'drafts', drafts()[0], 'Home.md');
  assert.ok(!existsSync(home_md) || !readFileSync(home_md, 'utf8').includes('README.md'));
});

test('a README that may hold a secret is not sent, and is listed', (t) => {
  const { home, drafts, run, ok, record } = perlProject(t, ['# Todo\n', 'pass', "word = 'hunter", "two'\n"].join(''));
  const result = run();
  ok(result);
  assert.ok(!sentText(record).includes('huntertwo'));
  assert.match(result.stdout, /README\.md: may hold a secret/);
});

test('without a README there is no about step', (t) => {
  const { run, ok, record } = perlProject(t);
  const result = run();
  ok(result);
  assert.ok(!result.stdout.includes('about.json'));
  assert.ok(!sentText(record).includes('README ('));
});

test('a finding that takes itself back starts no fix round', (t) => {
  const { run, ok } = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_REVIEW: 'withdrawn' });
  const result = run();
  ok(result);
  assert.match(result.stdout, /dropped 1 finding\(s\)/);
  assert.ok(!result.stdout.includes('Fix Loop'));
  assert.match(result.stdout, /VERITY COMPLETE/);
});

test('a real difference still starts the fix rounds, and stops after three', (t) => {
  const { run } = setup(t, { ANTHROPIC_API_KEY: 'stub', STUB_REVIEW: 'real' });
  const result = run();
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal((result.stdout.match(/Fix Loop \(iteration/g) || []).length, 3);
  assert.match(result.stdout, /VERITY STOP/);
});
