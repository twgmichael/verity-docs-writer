// Fixes the script makes to the pages the model wrote, so counts, lists and links
// do not depend on how the model worded them. Each fix can be run again on a page
// it has already fixed and changes nothing the second time.

import { splitSkipped } from './skipped.mjs';

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A list entry or table row that names one of the files, in backticks or plain.
const names = (line, paths) => paths.some((p) => new RegExp(`(?<![\\w./-])${escape(p)}(?![\\w/-]|\\.\\w)`).test(line));
const listEntry = /^\s*(?:[-*+]|\d+\.)\s|^\s*\|/;
const unreadHeading = /^#{2,4}\s*(?:source\s+)?files?\s+(?:not\s+read|skipped|left\s+out|not\s+scanned)\b/i;

// Takes out any list of unread files the model added. The only list of files is the
// one the script adds to Home.md, which this leaves alone.
export function stripUnreadList(page, paths) {
  const { before, block, after } = splitSkipped(page);
  const clean = (text) => {
    const kept = [];
    let skipping = false;
    let removed = 0;
    for (const line of text.split('\n')) {
      if (unreadHeading.test(line)) { skipping = true; removed += 1; continue; }
      if (skipping) {
        if (/^#{1,6}\s/.test(line) || /^---\s*$/.test(line)) skipping = false;
        else { removed += line.trim() ? 1 : 0; continue; }
      }
      if (paths.length && listEntry.test(line) && names(line, paths)) { removed += 1; continue; }
      kept.push(line);
    }
    return { text: kept.join('\n').replace(/\n{3,}/g, '\n\n'), removed };
  };
  const a = clean(before);
  const b = clean(after);
  return { page: a.text + block + b.text, removed: a.removed + b.removed };
}

// Runs of lines that start with a pipe.
function tables(text) {
  const lines = text.split('\n');
  const found = [];
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim().startsWith('|')) { i += 1; continue; }
    let j = i;
    while (j < lines.length && lines[j].trim().startsWith('|')) j += 1;
    if (j - i >= 2 && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) found.push({ from: i, to: j });
    i = j;
  }
  return { lines, found };
}

const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const nothing = (cell) => /^(?:[-–—]*|n\/a|none)$/i.test(cell);

// A table whose only row says there is nothing to list ("No fields listed", with a
// dash for the rest) tells the reader nothing, so it goes.
export function dropEmptyTables(page) {
  const { lines, found } = tables(page);
  let removed = 0;
  for (const { from, to } of [...found].reverse()) {
    const rows = lines.slice(from + 2, to);
    if (rows.length !== 1) continue;
    const [first, ...rest] = cells(rows[0]);
    if (/^no(?:ne)?\b/i.test(first) && rest.length && rest.every(nothing)) {
      lines.splice(from, to - from);
      removed += 1;
    }
  }
  return { page: lines.join('\n').replace(/\n{3,}/g, '\n\n'), removed };
}

// The table of pages and what they hold, from the scan results. It takes the place
// of the model's table of links, or goes before the footer when there is none.
export function setCountsTable(page, rows) {
  if (!rows.length) return page;
  const table = ['| Page | Count |', '| --- | --- |', ...rows.map(([name, text]) => `| [[${name}]] | ${text} |`)].join('\n');
  const { lines, found } = tables(page);
  const links = found.find(({ from, to }) => {
    const body = lines.slice(from + 2, to);
    return body.length && body.every((row) => /^\[\[[^\]]+\]\]$/.test(cells(row)[0]));
  });
  if (links) {
    lines.splice(links.from, links.to - links.from, table);
    return lines.join('\n');
  }
  const footer = page.lastIndexOf('\n---\n');
  const section = `## Pages\n\n${table}\n\n`;
  return footer === -1 ? `${page.replace(/\n*$/, '\n\n')}${section.trimEnd()}\n` : `${page.slice(0, footer + 1)}${section}${page.slice(footer + 1)}`;
}

export const countOf = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
