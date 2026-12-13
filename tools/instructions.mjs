// The instruction files: the prompts and rules that steer an advanced run. Each run
// records a hash of the ones it used, so two runs can be told apart by what they
// were told to do. Only Verity's own file names and hashes are recorded, never
// anything from the project being documented.
//
// A run "uses" every shared prompt, models.json, and, for each plugin it selected
// (and any plugin that one depends on), the plugin's prompts, pages.md, checks.md
// and manifest.json. Files that steer only easy mode (START.md, AGENTS.md,
// CLAUDE.md, easy-mode.md) are not included, so editing them does not change an
// advanced run's hash. Every shared prompt counts even if the run did not call it
// (a run with no errors never calls the fix prompt), so the hash does not depend on
// which path the run took.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const FIXED = ['models.json'];
const PLUGIN_FILES = ['manifest.json', 'pages.md', 'checks.md'];

const sha = (text) => createHash('sha256').update(text).digest('hex');

// Line endings are normalized, so a Windows checkout gives the same hash.
export const hashText = (text) => sha(text.replace(/\r\n/g, '\n'));

const posix = (p) => p.split(path.sep).join('/');

function promptsIn(root, dir) {
  const full = path.join(root, dir);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => posix(path.join(dir, e.name)));
}

// The selected plugins plus any they depend on, each once.
export function pluginsUsed(root, ids) {
  const seen = [];
  const add = (id) => {
    if (seen.includes(id)) return;
    seen.push(id);
    try {
      const manifest = JSON.parse(readFileSync(path.join(root, 'plugins', id, 'manifest.json'), 'utf8'));
      for (const dep of manifest.depends_on ?? []) add(dep);
    } catch { /* a missing manifest is recorded as a missing file */ }
  };
  for (const id of ids) add(id);
  return seen.sort();
}

// Paths, relative to the Verity folder, of the instruction files an advanced run uses.
export function instructionFiles(root, ids = []) {
  const files = [...FIXED, ...promptsIn(root, 'prompts')];
  for (const id of pluginsUsed(root, ids)) {
    const base = `plugins/${id}`;
    files.push(...promptsIn(root, `${base}/prompts`));
    for (const name of PLUGIN_FILES) {
      const rel = `${base}/${name}`;
      // The manifest always exists for a plugin; the others only when it has them.
      if (name === 'manifest.json' || existsSync(path.join(root, rel))) files.push(rel);
    }
  }
  return [...new Set(files)].sort();
}

// One hash per file, and one over all of them. A file that is not there has a null hash.
export function hashInstructions(root, ids = []) {
  const files = instructionFiles(root, ids).map((rel) => {
    let hash = null;
    try { hash = hashText(readFileSync(path.join(root, rel), 'utf8')); } catch { /* missing */ }
    return { path: rel, sha256: hash };
  });
  const combined = sha(files.map((f) => `${f.path}:${f.sha256 ?? 'missing'}`).join('\n'));
  return { combined, files };
}
