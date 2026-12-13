// File helpers shared by discovery and the plugins. They never follow symlinks.

import { readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

// Dependencies, build output and caches. Dot folders are skipped as well.
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'coverage', 'storage', 'tmp', 'logs', '__pycache__', 'venv']);

// Every source-tree file as a posix path relative to root, shallowest first.
export function listFiles(root) {
  const found = [];
  const walk = (dir, prefix) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
      } else if (entry.isFile()) found.push(`${prefix}${entry.name}`);
    }
  };
  walk(root, '');
  const depth = (p) => p.split('/').length;
  return found.sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
}

// The third-party and generated folders that listFiles leaves out, as posix paths with a
// trailing slash. They are named, not searched.
export function leftOutFolders(root) {
  const found = [];
  const walk = (dir, prefix) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (SKIP_DIRS.has(entry.name)) found.push(`${prefix}${entry.name}/`);
      else walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
    }
  };
  walk(root, '');
  return found.sort();
}

// All files under a folder with one extension, with their contents.
export async function collectFiles(absDir, { ext, excludeDirs = [] }) {
  const results = [];
  async function walk(dir) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const absPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!excludeDirs.includes(entry.name)) await walk(absPath);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        let content;
        try { content = await fs.readFile(absPath, 'utf8'); } catch { content = '(unreadable)'; }
        results.push({ relPath: path.relative(absDir, absPath), absPath, content });
      }
    }
  }
  await walk(absDir);
  return results;
}

export function bundle(files) {
  if (!files.length) return '(no files found)';
  return files.map((f) => `=== FILE: ${f.relPath} ===\n${f.content}`).join('\n\n');
}

export function chunk(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}
