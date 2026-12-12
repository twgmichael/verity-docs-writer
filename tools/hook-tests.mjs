#!/usr/bin/env node
// Runs the test suite from a git hook, only when the named variable is "true"
// (see isEnabled in sweep.mjs). It tests the working files, not the staged copy.
//
//   node tools/hook-tests.mjs LOCAL_TESTING_ON_COMMIT

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLog } from './log.mjs';
import { isEnabled } from './sweep.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2];

startLog('hook-tests');

if (!name) {
  console.error('usage: hook-tests.mjs <variable name>');
  process.exitCode = 2;
} else if (!isEnabled(name)) {
  console.log(`tests: off. Set ${name}=true in .env to enable them.`);
} else {
  const files = readdirSync(path.join(ROOT, 'test'))
    .filter((f) => f.endsWith('.test.mjs'))
    .map((f) => path.join('test', f));
  // The tests start sessions of their own, so they must not join this one.
  const { VERITY_SESSION: _session, ...env } = process.env;
  const run = spawnSync(process.execPath, ['--test', ...files], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
  // Captured, then printed, so the test results reach the log too.
  if (run.stdout) console.log(run.stdout.trimEnd());
  if (run.stderr) console.error(run.stderr.trimEnd());
  if (run.error) console.error(`tests: could not run: ${run.error.message}`);
  process.exitCode = run.status ?? 2;
}
