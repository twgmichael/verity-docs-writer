import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LOG_DIR, newSessionId, redact, stamp, startLog } from '../tools/log.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// A command must not join a session the developer's shell or hook has set.
const clean = (env) => {
  const { VERITY_SESSION: _s, VERITY_BACKGROUND_SESSION: _b, ...rest } = process.env;
  return { ...rest, ...env };
};

const sessions = (dir) => readdirSync(dir).filter((f) => existsSync(path.join(dir, f, 'session.log'))).sort();
const text = (dir) => sessions(dir).map((f) => readFileSync(path.join(dir, f, 'session.log'), 'utf8')).join('');

function logged(t, args, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: clean({ ...env, VERITY_LOG_DIR: dir }) });
  return { run, dir, text: text(dir) };
}

test('logs go to the logs folder by default', (t) => {
  if (process.env.VERITY_LOG_DIR) return t.skip('VERITY_LOG_DIR is set');
  assert.equal(LOG_DIR, path.join(ROOT, 'logs'));
});

test('redacts keys and tokens', () => {
  const key = ['sk-', 'ant-api03-', 'A'.repeat(30)].join('');
  assert.equal(redact(`key ${key} end`), 'key [redacted] end');
  assert.equal(redact(`Bearer ${'b'.repeat(24)}`), 'Bearer [redacted]');
  assert.equal(redact('nothing secret'), 'nothing secret');
});

test('logs output, errors and the exit code with timestamps', (t) => {
  const script = `
    import { startLog } from './tools/log.mjs';
    startLog('demo');
    console.log('one');
    console.error('key ' + 'sk-' + 'A'.repeat(30));
    process.exit(3);`;
  const { run, text: logText } = logged(t, ['--input-type=module', '-e', script]);
  assert.equal(run.status, 3);
  assert.match(logText, /^\d{4}-\d\d-\d\dT[\d:.]+Z demo\[\d+\] INFO start:/);
  assert.match(logText, /INFO one\n/);
  assert.match(logText, /ERROR key \[redacted\]\n/);
  assert.match(logText, /INFO end: exit=3 after \d+ms/);
  assert.ok(!logText.includes('AAAAAAAA'));
});

// No key means the pipeline stops before it contacts any provider.
test('pipeline logs a failed start, and still writes its summary', (t) => {
  const { run, dir, text: logText } = logged(t, ['run-verity.mjs', '--repo', 'no-such-folder'], { ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', LLM_PRIMARY_PROVIDER: '' });
  assert.equal(run.status, 1);
  assert.match(logText, /verity\[\d+\] ERROR ERROR: No API key set/);
  assert.match(logText, /end: exit=1/);
  const [session] = sessions(dir);
  assert.match(session, /^\d{8}-\d{6}-pipeline-\d+$/);
  const summary = JSON.parse(readFileSync(path.join(dir, session, 'run-summary.json'), 'utf8'));
  assert.equal(summary.status, 'failed');
  assert.equal(summary.exit_code, 1);
});

test('separate sessions never share a folder or a file', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = "import { startLog } from './tools/log.mjs'; startLog('demo'); console.log('hello');";
  for (let i = 0; i < 2; i++) spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: clean({ VERITY_LOG_DIR: dir }) });
  const found = sessions(dir);
  assert.equal(found.length, 2);
  for (const f of found) {
    assert.match(f, /^\d{8}-\d{6}-demo-\d+(-\d+)?$/);
    assert.equal((readFileSync(path.join(dir, f, 'session.log'), 'utf8').match(/INFO start:/g) || []).length, 1);
  }
});

test('commands under one VERITY_SESSION write into one session.log, each line naming its command', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = newSessionId('pre-commit', dir);
  for (const name of ['first', 'second']) {
    const script = `import { startLog } from './tools/log.mjs'; startLog('${name}'); console.log('hello from ${name}');`;
    spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: clean({ VERITY_LOG_DIR: dir, VERITY_SESSION: id }) });
  }
  assert.deepEqual(sessions(dir), [id]);
  const logText = readFileSync(path.join(dir, id, 'session.log'), 'utf8');
  assert.match(logText, / first\[\d+\] INFO hello from first\n/);
  assert.match(logText, / second\[\d+\] INFO hello from second\n/);
  assert.ok(logText.indexOf('hello from first') < logText.indexOf('hello from second'));
});

test('session.mjs gives a hook one session, and nothing when one is set', () => {
  const run = (env) => spawnSync(process.execPath, ['tools/session.mjs', 'pre-commit'], { cwd: ROOT, encoding: 'utf8', env: clean(env) }).stdout;
  assert.match(run({}), /^export VERITY_SESSION='\d{8}-\d{6}-pre-commit-\d+'\n$/);
  assert.equal(run({ VERITY_SESSION: 'already-set' }), '');
});

test('two sessions in one process get different folders', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = startLog('same', { dir, inherit: false });
  const b = startLog('same', { dir, inherit: false });
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.dir, b.dir);
  assert.equal(sessions(dir).length, 2);
});

test('the stamp is local time as YYYYMMDD-HHMMSS', () => {
  assert.equal(stamp(new Date(2026, 11, 12, 9, 5, 7)), '20261212-090507');
});
