// Tells the reader which files were left out, at the top of the home page. Written
// by the script, not by the model, so the list is complete.

const START = '<!-- verity:not-read -->';
const END = '<!-- /verity:not-read -->';
// Not source in the first place, so leaving them out hides nothing.
const NOISE = new Set(['binary', 'not source code']);

// The page without the list this script adds, so the tests never see it.
export function withoutSkipped(page) {
  return page.replace(new RegExp(`${START}[\\s\\S]*?${END}\\n*`, 'g'), '');
}

// The page cut around the script's list: what comes before it, the list, and the rest.
export function splitSkipped(page) {
  const found = new RegExp(`${START}[\\s\\S]*?${END}\\n*`).exec(page);
  if (!found) return { before: page, block: '', after: '' };
  return { before: page.slice(0, found.index), block: found[0], after: page.slice(found.index + found[0].length) };
}

export function worthListing(entries) {
  // Dot files are never read, and the page says so.
  const hidden = (e) => e.path.split('/').some((part) => part.startsWith('.'));
  const byPath = new Map(entries.filter((e) => !NOISE.has(e.reason) && !hidden(e)).map((e) => [e.path, e]));
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

// The folder a file sits in, for counting: the first folder, or "(top level)".
const topFolder = (p) => (p.includes('/') ? `${p.split('/')[0]}/` : '(top level)');

// Files named one by one (held for safety or over a limit), and the others, counted by folder.
function groups(entries) {
  const list = worthListing(entries);
  const others = list.filter((e) => e.other);
  const counts = new Map();
  for (const e of others) counts.set(topFolder(e.path), (counts.get(topFolder(e.path)) ?? 0) + 1);
  return { named: list.filter((e) => !e.other), others, folders: [...counts].sort((x, y) => x[0].localeCompare(y[0])) };
}

// Replaces any earlier list, and puts the new one under the page title. Files held for
// safety or over a limit are named. Other files are counted by folder, with the full
// list on Files-Not-Read.md. Third-party folders get one line each.
export function addSkipped(page, entries, { thirdParty = [] } = {}) {
  const clean = page.replace(new RegExp(`${START}[\\s\\S]*?${END}\\n*`, 'g'), '');
  const { named, others, folders } = groups(entries);
  if (!named.length && !others.length && !thirdParty.length) return clean;
  const section = [
    START,
    '## Files not read',
    '',
    'These pages do not cover the files below. Environment and other dot files, and binary',
    'files, are never read and are not listed. Remove this section before publishing if the',
    'file names are sensitive.',
    '',
    ...(named.length ? ['Left out as a precaution or by a safety limit:', '', ...named.map((e) => `- \`${e.path}\`: ${e.reason}`), ''] : []),
    ...(others.length ? [
      `Not covered by the plugins used (${others.length} files), by folder:`, '',
      ...folders.map(([folder, n]) => `- \`${folder}\`: ${n}`),
      '', 'The full list is on [[Files-Not-Read]].', '',
    ] : []),
    ...(thirdParty.length ? ['Third-party and generated folders, never read:', '', ...thirdParty.map((f) => `- \`${f}\``), ''] : []),
    END,
    '',
    '',
  ].join('\n');
  const title = /^# .*\n+/.exec(clean);
  const at = title ? title[0].length : 0;
  return clean.slice(0, at) + section + clean.slice(at);
}

// The page that lists every other file not read, or null when there are none.
export function notReadPage(entries, now = new Date()) {
  const { others } = groups(entries);
  if (!others.length) return null;
  const byFolder = new Map();
  for (const e of others) byFolder.set(topFolder(e.path), [...(byFolder.get(topFolder(e.path)) ?? []), e]);
  const body = [...byFolder].sort((x, y) => x[0].localeCompare(y[0])).flatMap(([folder, files]) => [
    `## ${folder}`, '', '| File | Why it was not read |', '| --- | --- |',
    ...files.map((e) => `| \`${e.path}\` | ${e.reason} |`), '',
  ]);
  return [
    '# Files Not Read', '',
    `${others.length} files were not read because the plugins used do not cover them. Only the major`,
    'language or framework is documented. Dot files and binary files are not listed.', '',
    ...body, '---', `*Last updated: ${now.toISOString().slice(0, 10)} · Generated from source*`, '',
  ].join('\n');
}
