// Works out which plugins apply to a project, from the signals each plugin's
// manifest.json declares. No model calls. A project no plugin can run goes to
// the plugin whose detection strategy is "fallback".

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from './files.mjs';

// A plugin can be run by the script only if it has a pipeline.mjs.
export function loadPlugins(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(dir, e.name, 'manifest.json')))
    .map((e) => {
      const home = path.join(dir, e.name);
      const manifest = JSON.parse(readFileSync(path.join(home, 'manifest.json'), 'utf8'));
      return { id: manifest.plugin_id, dir: home, manifest, runnable: existsSync(path.join(home, 'pipeline.mjs')) };
    });
}

function read(file) {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

// The evidence a signal found, or null.
function check(signal, { root, files, matched }) {
  const { type, pattern, file } = signal;
  if (type === 'plugin_active') return matched.has(pattern) ? `${pattern} matched` : null;
  if (type === 'file_content') {
    // Without a named file this would mean reading everything, so it is skipped.
    return file && read(path.join(root, file)).includes(pattern) ? `${file} contains ${pattern}` : null;
  }
  if (type === 'file_glob') return existsSync(path.join(root, pattern)) ? `${pattern} found` : null;
  if (type === 'file_extension') {
    const count = files.filter((f) => f.endsWith(pattern.replace(/^\*/, ''))).length;
    return count >= (signal.min_count || 1) ? `${count} ${pattern} files` : null;
  }
  return null;
}

// Dependencies come before the plugins that build on them.
function byDependency(plugins) {
  const ordered = [];
  const visit = (p) => {
    if (!p || ordered.includes(p)) return;
    for (const id of p.manifest.depends_on || []) visit(plugins.find((x) => x.id === id));
    ordered.push(p);
  };
  plugins.forEach(visit);
  return ordered;
}

export function discover(root, plugins, { only = null } = {}) {
  const files = listFiles(root);
  const extensions = {};
  for (const f of files) {
    const ext = path.extname(f);
    if (ext) extensions[ext] = (extensions[ext] || 0) + 1;
  }

  const matched = new Map();
  const selected = [];
  const add = (p, evidence) => selected.push({ id: p.id, evidence });

  if (only) {
    const wanted = new Set(only);
    for (const p of byDependency(plugins).reverse()) {
      if (wanted.has(p.id)) for (const id of p.manifest.depends_on || []) wanted.add(id);
    }
    for (const id of wanted) {
      const p = plugins.find((x) => x.id === id);
      if (!p?.runnable) throw new Error(`no runnable plugin named ${id}`);
    }
    for (const p of byDependency(plugins)) if (wanted.has(p.id)) add(p, 'chosen with --plugin');
  } else {
    for (const p of byDependency(plugins)) {
      const { strategy, signals } = p.manifest.detection;
      if (strategy === 'fallback') continue;
      const found = signals.map((s) => check(s, { root, files, matched }));
      const hit = strategy === 'all' ? found.every(Boolean) : found.some(Boolean);
      if (!hit) continue;
      const evidence = found.filter(Boolean).join('; ');
      matched.set(p.id, evidence);
      const ready = (p.manifest.depends_on || []).every((id) => selected.some((s) => s.id === id));
      if (p.runnable && ready) add(p, evidence);
    }
  }

  // A plugin can stand aside when another has matched, so languages do not mix.
  if (!only) {
    for (const p of plugins.filter((x) => x.manifest.not_with?.some((id) => matched.has(id)))) {
      matched.delete(p.id);
      const at = selected.findIndex((s) => s.id === p.id);
      if (at !== -1) selected.splice(at, 1);
    }
  }

  if (!selected.length) {
    const fallback = plugins.find((p) => p.manifest.detection.strategy === 'fallback');
    if (!fallback?.runnable) throw new Error('no plugin matches and there is no default plugin');
    add(fallback, 'no other plugin can run this project');
  }

  return {
    extensions,
    matched: [...matched].map(([id, evidence]) => ({ id, evidence })),
    plugins: selected,
  };
}
