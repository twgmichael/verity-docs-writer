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

// Replaces any earlier list, and puts the new one under the page title.
export function addSkipped(page, entries) {
  const clean = page.replace(new RegExp(`${START}[\\s\\S]*?${END}\\n*`, 'g'), '');
  const list = worthListing(entries);
  if (!list.length) return clean;
  const section = [
    START,
    '## Files not read',
    '',
    'These files were left out as a precaution or by a safety limit, so these pages',
    'do not cover what is in them. Environment and other dot files are never read.',
    'Remove this section before publishing if the file names are sensitive.',
    '',
    ...list.map((e) => `- \`${e.path}\`: ${e.reason}`),
    END,
    '',
    '',
  ].join('\n');
  const title = /^# .*\n+/.exec(clean);
  const at = title ? title[0].length : 0;
  return clean.slice(0, at) + section + clean.slice(at);
}
