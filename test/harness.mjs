// Shared by the pipeline tests: a throwaway copy of Verity and a minimal project,
// and a way to run the whole pipeline against the stub provider.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PAGES = ['Database-Schema.md', 'Home.md', 'Models.md', 'Nova-Resources.md', 'Routes.md'];
// The sample project holds files no plugin reads (composer.json), so the script adds this page.
export const WRITTEN = ['Files-Not-Read.md', ...PAGES].sort();

export function setupRun(home, repo, providerEnv, ...args) {
  const preload = pathToFileURL(path.join(ROOT, 'test', 'stub-provider.mjs')).href;
  // Blank every provider setting so nothing from the developer's shell leaks in.
  const blank = Object.fromEntries(['STUB_REJECT', 'STUB_RECORD', 'STUB_REVIEW', 'SHADOW_CHECKS', 'VERITY_CAPTURE', 'VERITY_SESSION', 'VERITY_BACKGROUND_SESSION', 'NODE_OPTIONS', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'LLM_PRIMARY_PROVIDER', 'LLM_FALLBACK_PROVIDER', 'ANTHROPIC_MODEL', 'OPENAI_MODEL', 'VERITY_MAX_FILES', 'VERITY_MAX_FILE_KB'].map((k) => [k, '']));
  return spawnSync(process.execPath,
    ['--import', preload, 'run-verity.mjs', '--repo', repo, ...args],
    { cwd: home, encoding: 'utf8', timeout: 60000, env: { ...process.env, ...blank, ...providerEnv, VERITY_LOG_DIR: path.join(home, '..', 'logs') } });
}

// A copy of Verity and a minimal Laravel project, both thrown away afterwards.
export function setup(t, providerEnv = { ANTHROPIC_API_KEY: 'stub' }) {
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

export function assertPages(home, folder) {
  assert.deepEqual(readdirSync(path.join(home, 'drafts', folder)).sort(), WRITTEN);
  for (const page of PAGES) {
    const text = readFileSync(path.join(home, 'drafts', folder, page), 'utf8');
    // The script adds the counts to the home page; every other page is as written.
    if (page === 'Home.md') assert.ok(text.startsWith('# Stub page\n') && text.includes('| Page | Count |'), text);
    else assert.equal(text, '# Stub page\n');
  }
}
