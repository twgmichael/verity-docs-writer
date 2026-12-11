// The safety limits of general detection: defaults, overrides, order and prompts.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pickFiles, scan } from '../plugins/default/pipeline.mjs';
import { limitSettings } from '../tools/limits.mjs';

function project(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'limits-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

// Runs the scan with the stores held in memory, answering each question in turn.
async function runScan(root, { answers, env = {}, store = {}, fail = Infinity } = {}) {
  const sent = [];
  const questions = [];
  await scan({
    root,
    env,
    batchSize: 1,
    load: async (name) => (store[name] ? JSON.parse(store[name]) : null),
    save: async (name, data) => { store[name] = JSON.stringify(data); },
    step: async (name, build) => { store[name] = JSON.stringify(await build()); },
    rescan: async () => {},
    ask: async (_scanner, _label, [text]) => {
      if (sent.length >= fail) throw new Error('provider down');
      sent.push(/FILE: (\S+)/.exec(text)[1]);
      return { components: [{ name: sent.at(-1) }] };
    },
    prompt: answers ? async (q) => { questions.push(q); return answers.shift() ?? ''; } : null,
  });
  return { sent, questions, store, result: JSON.parse(store['source.json']) };
}

const THREE = { 'a.zz': 'one', 'b.zz': 'two', 'c.zz': 'three' };

test('reads application code before tests', (t) => {
  const root = project(t, { 'a_test.zz': 'x', 'tests/b.zz': 'x', 'src/deep/c.zz': 'x', 'latest.zz': 'x' });
  const names = pickFiles(root).files.map((f) => f.relPath);
  assert.deepEqual(names.slice(0, 2).sort(), ['latest.zz', 'src/deep/c.zz']);
});

test('limit settings are blank, a number or "all"', () => {
  assert.deepEqual(limitSettings({ VERITY_MAX_FILES: '', VERITY_MAX_FILE_KB: ' ' }), {});
  assert.deepEqual(limitSettings({ VERITY_MAX_FILES: '500', VERITY_MAX_FILE_KB: 'ALL' }), { files: 500, fileKb: Infinity });
  for (const bad of ['0', '-1', '1.5', 'lots']) assert.throws(() => limitSettings({ VERITY_MAX_FILES: bad }), /VERITY_MAX_FILES/);
});

test('no limit setting or answer lifts a safety skip', async (t) => {
  const secret = `${['pass', 'word'].join('')} = "${'x'.repeat(12)}"`;
  const root = project(t, { 'a.zz': 'fine', 'server.pem': 'x', 'conf.zz': secret, 'big.zz': `${secret}\n${'y'.repeat(200000)}` });
  const { sent, result } = await runScan(root, { env: { VERITY_MAX_FILES: 'all', VERITY_MAX_FILE_KB: 'all' } });
  assert.deepEqual(sent, ['a.zz']);
  assert.deepEqual(result.files_skipped.map((f) => f.path).sort(), ['big.zz', 'conf.zz', 'server.pem']);
});

test('"all" at the first question reads everything', async (t) => {
  const root = project(t, { 'a.zz': 'x', 'big.zz': 'y'.repeat(200000) });
  const { sent, questions } = await runScan(root, { answers: ['all'] });
  assert.deepEqual(sent, ['a.zz', 'big.zz']);
  assert.equal(questions.length, 1);
});

test('"stop" ends the run before any request', async (t) => {
  const root = project(t, { 'big.zz': 'y'.repeat(200000) });
  await assert.rejects(runScan(root, { answers: ['stop'] }), (err) => err.stopped);
});

test('"continue" at the file limit reads the rest, once each', async (t) => {
  const files = Object.fromEntries(Array.from({ length: 202 }, (_, i) => [`f${String(i).padStart(3, '0')}.zz`, 'x']));
  const root = project(t, files);
  const stopped = await runScan(root, { answers: ['', ''] });
  assert.equal(stopped.sent.length, 200);
  assert.equal(stopped.result.files_skipped.length, 2);
  const { sent, questions, result } = await runScan(root, { answers: ['', 'continue'] });
  assert.equal(new Set(sent).size, 202);
  assert.equal(sent.length, 202);
  assert.equal(questions.length, 2);
  assert.equal(result.files_skipped.length, 0);
});

test('a stopped scan resumes where it left off', async (t) => {
  const root = project(t, THREE);
  const store = {};
  await assert.rejects(runScan(root, { store, fail: 2 }), /provider down/);
  const { sent, result } = await runScan(root, { store });
  assert.deepEqual(sent, ['c.zz']);
  assert.equal(result.components.length, 3);
});

test('a very long line is checked quickly', (t) => {
  const root = project(t, { 'big.zz': 'y'.repeat(300000) });
  const started = Date.now();
  pickFiles(root, { files: 1, fileKb: Infinity });
  assert.ok(Date.now() - started < 3000);
});
