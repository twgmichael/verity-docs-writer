import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LOG_DIR, redact } from '../tools/log.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function logged(t, args, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, args, {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env, VERITY_LOG_DIR: dir },
  });
  const text = readdirSync(dir).map((f) => readFileSync(path.join(dir, f), 'utf8')).join('');
  return { run, text };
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
  const { run, text } = logged(t, ['--input-type=module', '-e', script]);
  assert.equal(run.status, 3);
  assert.match(text, /^\d{4}-\d\d-\d\dT[\d:.]+Z demo\[\d+\] INFO start:/);
  assert.match(text, /INFO one\n/);
  assert.match(text, /ERROR key \[redacted\]\n/);
  assert.match(text, /INFO end: exit=3 after \d+ms/);
  assert.ok(!text.includes('AAAAAAAA'));
});

// No key means the pipeline stops before it contacts any provider.
test('pipeline logs a failed start', (t) => {
  const { run, text } = logged(t, ['run-verity.mjs', '--repo', 'no-such-folder'], { ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', LLM_PRIMARY_PROVIDER: '' });
  assert.equal(run.status, 1);
  assert.match(text, /verity\[\d+\] ERROR ERROR: No API key set/);
  assert.match(text, /end: exit=1/);
});
