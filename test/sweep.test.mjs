import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { identity, signer, withSignoff } from '../tools/add-signoff.mjs';
import { isSignedOff, unsignedCommits } from '../tools/check-dco.mjs';
import { isEnabled, parseTerms, scanDir, scanFile, scanMessage, scanRange, scanStaged, scanText, termStatus } from '../tools/sweep.mjs';

// Fake secrets are assembled at run time so this file passes its own scan.
const join = (...parts) => parts.join('');
const labels = (findings) => findings.map((f) => f.label);

test('detects each kind of secret or private value', () => {
  const samples = {
    'API key (sk-)': join('sk-', 'ant-api03-', 'A'.repeat(30)),
    'GitHub token': join('ghp', '_', 'a'.repeat(36)),
    'AWS access key ID': join('AK', 'IA', 'B'.repeat(16)),
    'private key': join('-----BEGIN ', 'RSA PRIVATE', ' KEY-----'),
    'hardcoded credential': join('pass', 'word = "', 'hunter2hunter2', '"'),
    'user home path': join('/Us', 'ers/somebody/project'),
    'private IP address': join('192.', '168.1.20'),
    'email address': join('someone', '@', 'company.corp'),
  };
  for (const [label, sample] of Object.entries(samples)) {
    assert.ok(labels(scanText('x', sample)).includes(label), label);
  }
});

test('allows placeholders and documentation addresses', () => {
  const text = ['ANTHROPIC_API_KEY=', 'user@example.com', 'a@mail.example.org', 'dev@app.test'].join('\n');
  assert.deepEqual(scanText('x', text), []);
});

test('suppression covers paths but never keys or private terms', () => {
  assert.deepEqual(scanText('x', join('/ho', 'me/ci/work  # sweep:ok')), []);
  const key = join('sk-', 'proj-', 'C'.repeat(30), '  # sweep:ok');
  assert.deepEqual(labels(scanText('x', key)), ['API key (sk-)']);
  assert.deepEqual(labels(scanText('x', 'acme-widgets sweep:ok', ['Acme-Widgets'])), ['private term #1']);
});

test('findings do not repeat the private text', () => {
  const [finding] = scanText('x', 'about acme-widgets', ['acme-widgets']);
  assert.ok(!JSON.stringify(finding).includes('acme'));
});

test('blocks paths that must not be committed', () => {
  for (const name of ['.env', 'a/.env.local', 'state/output/x.json', 'drafts/app/Home.md', 'logs/a.txt', 'id.pem', 'run.log']) {
    assert.ok(labels(scanFile(name, Buffer.from('ok'))).some((l) => l.startsWith('blocked path')), name);
  }
  assert.deepEqual(scanFile('.env.example', Buffer.from('KEY=')), []);
});

test('only the prompt changelog may be a log file, and its contents are still scanned', () => {
  assert.deepEqual(scanFile('dev-tools/PROMPTS.log', Buffer.from('2026-12-13  prompts/a.md\n')), []);
  for (const name of ['PROMPTS.log', 'dev-tools/other.log', 'dev-tools/sub/PROMPTS.log', 'logs/PROMPTS.log', 'dev-tools/PROMPTS.log.bak.log']) {
    assert.ok(labels(scanFile(name, Buffer.from('ok'))).some((l) => l.startsWith('blocked path')), name);
  }
  // Private text and credentials in the changelog are still caught.
  assert.ok(scanFile('dev-tools/PROMPTS.log', Buffer.from('about acme-widgets'), ['acme-widgets']).length > 0);
  assert.ok(scanFile('dev-tools/PROMPTS.log', Buffer.from('key sk-ant-' + 'a'.repeat(40))).length > 0);
});

test('flags binary files and private file names', () => {
  assert.ok(labels(scanFile('a.bin', Buffer.from([1, 0, 2]))).includes('binary file, cannot be scanned'));
  assert.ok(labels(scanFile('acme/a.md', Buffer.from('ok'), ['acme'])).includes('private term #1 in file name'));
});

test('ignores sign-off addresses in commit messages only', () => {
  const email = join('dev', '@', 'company.corp');
  assert.deepEqual(scanMessage('m', `Fix\n\nSigned-off-by: A Dev <${email}>\n`, []), []);
  assert.deepEqual(labels(scanMessage('m', `ask ${email}`, [])), ['email address']);
});

test('staged scan reads the staged copy, not the working file', () => {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(' '));
    return Buffer.from(args[0] === 'diff' ? 'a.js\0' : join('AK', 'IA', 'D'.repeat(16)));
  };
  assert.deepEqual(labels(scanStaged([], git)), ['AWS access key ID']);
  assert.ok(calls.includes('show :a.js'));
});

test('range scan reads each commit', () => {
  const git = (args) => Buffer.from({
    'rev-list': 'aaaaaaaaaaaa\n',
    log: 'mentions acme',
    'diff-tree': 'a.js\0a.js\0',
    show: 'acme',
  }[args[0]]);
  const found = scanRange(['x..y'], ['acme'], git);
  assert.deepEqual(found.map((f) => f.name), ['aaaaaaaa (message)', 'aaaaaaaa:a.js']);
});

test('folder scan skips ignored material', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sweep-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'state'));
  writeFileSync(path.join(dir, 'state', 'a.md'), 'acme');
  writeFileSync(path.join(dir, '.env'), 'acme');
  writeFileSync(path.join(dir, 'b.md'), 'acme');
  assert.deepEqual(scanDir(dir, ['acme']).map((f) => f.name), ['b.md']);
});

test('reports the term count and fails in CI without terms', () => {
  assert.equal(termStatus(['a', 'b'], {}).message, 'sweep: 2 private term(s) loaded.');
  assert.equal(termStatus([], { CI: 'true' }).fail, true);
  assert.equal(termStatus(['a'], { CI: 'true' }).fail, false);
  assert.equal(termStatus([], {}).fail, false);
  assert.equal(termStatus([], { CI: 'false' }).fail, false);
});

test('comment lines add no terms, even with commas', () => {
  assert.deepEqual(parseTerms('# names, one per line\r\n  # a, b\r\nacme\r\n\r\none,two\r\n'), ['acme', 'one', 'two']);
  assert.deepEqual(parseTerms('# only, comments\n'), []);
});

test('hook scan is off unless set to true', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sweep-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(isEnabled('SWEEP_ON_COMMIT', dir, {}), false);
  writeFileSync(path.join(dir, '.env'), 'SWEEP_ON_COMMIT="true"\r\nSWEEP_ON_PUSH=false\n');
  assert.equal(isEnabled('SWEEP_ON_COMMIT', dir, {}), true);
  assert.equal(isEnabled('SWEEP_ON_PUSH', dir, {}), false);
  assert.equal(isEnabled('SWEEP_ON_COMMIT', dir, { SWEEP_ON_COMMIT: 'false' }), false);
});

test('requires a well-formed sign-off', () => {
  assert.ok(isSignedOff('Fix\n\nSigned-off-by: Jane Example <jane@example.com>\n'));
  assert.ok(!isSignedOff('Fix\n'));
  assert.ok(!isSignedOff('Signed-off-by: Jane Example'));
});

test('lists only unsigned commits', () => {
  const git = (args) => {
    if (args[0] === 'rev-list') return 'one\ntwo\n';
    return args.at(-1) === 'one' ? 'ok\n\nSigned-off-by: J <j@example.com>' : 'no';
  };
  assert.deepEqual(unsignedCommits(['x..y'], git), ['two']);
});

const WHO = 'Pat Example <pat@example.com>';

test('adds a sign-off that the check accepts, once', () => {
  const added = withSignoff('Fix the thing\n', WHO);
  assert.equal(added, `Fix the thing\n\nSigned-off-by: ${WHO}\n`);
  assert.ok(isSignedOff(added));
  assert.equal(withSignoff(added, WHO), added);
});

test('keeps a body, other trailers and git comment lines in order', () => {
  assert.equal(withSignoff('Title\n\nWhy.\n\nCo-Authored-By: A B <a@example.com>\n', WHO),
    `Title\n\nWhy.\n\nCo-Authored-By: A B <a@example.com>\nSigned-off-by: ${WHO}\n`);
  assert.equal(withSignoff('Title\n\n# Please enter\n# more\n', WHO), `Title\n\nSigned-off-by: ${WHO}\n\n# Please enter\n# more\n`);
});

test('leaves an empty message alone and reads the git identity', () => {
  assert.equal(withSignoff('# only comments\n', WHO), '# only comments\n');
  assert.equal(identity('Pat Example <pat@example.com> 1700000000 -0500'), WHO);
  assert.equal(identity('no email'), null);
});

test('the sign-off hook is off unless AUTO_SIGNOFF=true', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'signoff-'));
  try {
    assert.equal(isEnabled('AUTO_SIGNOFF', dir, {}), false);
    writeFileSync(path.join(dir, '.env'), 'AUTO_SIGNOFF=true\n');
    assert.equal(isEnabled('AUTO_SIGNOFF', dir, {}), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the sign-off names SIGNOFF_NAME and SIGNOFF_EMAIL from the environment or .env, else git', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'signer-'));
  const git = () => 'Git Person <git@example.com> 1700000000 -0500';
  try {
    assert.equal(signer({}, dir, git), 'Git Person <git@example.com>');
    writeFileSync(path.join(dir, '.env'), 'SIGNOFF_NAME=Pat Example\nSIGNOFF_EMAIL=pat@example.com\n');
    assert.equal(signer({}, dir, git), WHO);
    assert.equal(signer({ SIGNOFF_EMAIL: 'other@example.com' }, dir, git), 'Pat Example <other@example.com>');
    writeFileSync(path.join(dir, '.env'), 'SIGNOFF_NAME=\nSIGNOFF_EMAIL=only@example.com\n');
    assert.equal(signer({}, dir, git), 'Git Person <only@example.com>');
    assert.equal(signer({}, dir, () => ''), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
