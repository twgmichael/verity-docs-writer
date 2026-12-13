import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { describePlan, makePlan } from '../tools/plan.mjs';

function project(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

test('the plan names the languages, plugin, limits and counts, and calls no model', async (t) => {
  const root = project(t, {
    'lib/A.pm': 'package A;\n1;\n', 'bin/run.pl': 'print 1;\n', 'tool.sh': 'echo hi\n',
    'vendor/x/y.pm': 'package Y;\n1;\n',
  });
  const plan = await makePlan(root, { env: {} });
  assert.deepEqual(plan.plugins, ['perl']);
  assert.equal(plan.read, 2);
  assert.equal(plan.other, 1);
  assert.deepEqual(plan.thirdParty, ['vendor/']);
  const text = describePlan(plan);
  assert.match(text, /Languages by code size: Perl \d+%/);
  assert.match(text, /Plugins: perl/);
  assert.match(text, /Safety limits: up to 200 files, 100 KB per file/);
  assert.match(text, /Files to read: 2/);
  assert.match(text, /Other files the plugins do not cover: 1/);
  assert.match(text, /Third-party folders never read: vendor\//);
});

test('a limit that cuts migrations is called out in the plan', async (t) => {
  const root = project(t, {
    'composer.json': '{"require":{"laravel/framework":"*"}}', 'artisan': '#!/usr/bin/env php\n',
    'routes/web.php': '<?php\n', 'app/Models/User.php': '<?php\n',
    'database/migrations/2020_01_01_000000_a.php': '<?php\n', 'database/migrations/2020_01_02_000000_b.php': '<?php\n',
  });
  const plan = await makePlan(root, { env: { VERITY_MAX_FILES: '3' } });
  assert.equal(plan.read, 3);
  assert.equal(plan.overCount, 1);
  assert.deepEqual(plan.cut.map((c) => c.group), ['migrations']);
  assert.match(describePlan(plan), /Some migrations would be left out/);
});
