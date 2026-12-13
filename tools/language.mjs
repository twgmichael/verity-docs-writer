// Which language holds the most code, by script with no model calls. Templates, markup,
// styles, data and documentation do not count. Third-party and generated folders are
// already left out of the file list (tools/files.mjs).

import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from './files.mjs';

// Extensions that count as code, and the interpreters named on a first line, are data in
// languages.json, so this script names no language.
const { extensions: LANGUAGES, interpreters } = JSON.parse(readFileSync(new URL('./languages.json', import.meta.url), 'utf8'));
const BY_EXTENSION = new Map(Object.entries(LANGUAGES).flatMap(([name, exts]) => exts.map((e) => [e, name])));
const SHEBANG = Object.entries(interpreters).map(([name, pattern]) => [new RegExp(pattern), name]);

// The language of one file, or null when it is not code.
export function languageOf(rel, firstLine = '') {
  const ext = path.extname(rel).toLowerCase();
  if (ext) return BY_EXTENSION.get(ext) ?? null;
  const found = /^#!(.*)/.exec(firstLine);
  return found ? (SHEBANG.find(([re]) => re.test(found[1]))?.[1] ?? null) : null;
}

// Code size by language, largest first, each with a whole-number share.
export function languageShares(root, files = listFiles(root)) {
  const sizes = new Map();
  for (const rel of files) {
    const abs = path.join(root, rel);
    let language = languageOf(rel);
    if (!language && !path.extname(rel)) {
      try { language = languageOf(rel, readFileSync(abs, 'utf8').slice(0, 200).split('\n')[0]); } catch { /* unreadable */ }
    }
    if (!language) continue;
    try { sizes.set(language, (sizes.get(language) ?? 0) + statSync(abs).size); } catch { /* gone */ }
  }
  const total = [...sizes.values()].reduce((a, b) => a + b, 0);
  return [...sizes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([language, bytes]) => ({ language, bytes, percent: total ? Math.round((bytes / total) * 100) : 0 }));
}

export const majorLanguage = (shares) => shares[0]?.language ?? null;

// "PHP 61%, JavaScript 30%, Python 9%". Languages under 1% are left out.
export const describeShares = (shares) => shares.filter((s) => s.percent >= 1).map((s) => `${s.language} ${s.percent}%`).join(', ');

export const extensionsOf = (language) => LANGUAGES[language] ?? [];
