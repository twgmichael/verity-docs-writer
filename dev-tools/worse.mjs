#!/usr/bin/env node
// Did the run get worse after the instruction files changed?
//
// A tool for people developing Verity. It reads the run summaries in the repo's
// git-ignored logs/ folder, finds the latest comparable earlier run, prints
// the two side by side, and writes logs/<session>/verdict.md with a place for the
// developer's own notes.
//
//   node dev-tools/worse.mjs [session] [--baseline <session>] [--repo <folder>]
//
// Exit codes: 0 not worse, 1 worse, 2 no comparison could be made.
//
// One run on each side cannot prove a change helped or hurt, because a single run
// varies. "Worse" means look closer. "Not worse" means no hard signal.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOTES = '## Developer notes';

// Every pipeline summary in a logs folder, oldest first. Session ids start with a
// local timestamp, so the names sort in time order.
export function loadSummaries(logs) {
  if (!existsSync(logs)) return [];
  const found = [];
  for (const name of readdirSync(logs).sort()) {
    try {
      const s = JSON.parse(readFileSync(path.join(logs, name, 'run-summary.json'), 'utf8'));
      if (s.command === 'pipeline') found.push(s);
    } catch { /* not a session folder, or no summary */ }
  }
  return found;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Why a run cannot be compared at all, or null.
export function whyNotComparable(s) {
  if (!s) return 'no such session';
  if (s.resumed_from) return 'it is a resumed session, which made only test calls';
  if (!s.instructions?.combined) return 'it has no instruction hashes (it ran before they were recorded)';
  return null;
}

// The latest earlier run of the same project, provider and model that finished, was
// not resumed, and used different instruction files.
export function pickBaseline(summaries, current) {
  return [...summaries]
    .filter((s) => s.session < current.session)
    .reverse()
    .find((s) => s.run.slug === current.run.slug
      && s.providers.primary === current.providers.primary
      && same(s.providers.models.standard, current.providers.models.standard)
      && s.status === 'complete'
      && !s.resumed_from
      && s.instructions?.combined
      && s.instructions.combined !== current.instructions.combined) ?? null;
}

// Which instruction files differ between the two runs.
export function changedFiles(base, now) {
  const before = new Map(base.instructions.files.map((f) => [f.path, f.sha256]));
  const after = new Map(now.instructions.files.map((f) => [f.path, f.sha256]));
  return {
    changed: [...after].filter(([p, h]) => before.has(p) && before.get(p) !== h).map(([p]) => p),
    added: [...after.keys()].filter((p) => !before.has(p)),
    removed: [...before.keys()].filter((p) => !after.has(p)),
  };
}

// A baseline of nothing counts as a rise only when the new run has two or more.
const rose = (before, now) => (before > 0 ? now > before * 1.5 : now >= 2);

// Warnings and dropped findings in the last test round. The summary's own totals add
// up every round, so a run with fix rounds always looks worse than one without.
// Older summaries with no round detail fall back to the totals.
const CHECKS = ['accuracy', 'completeness', 'integrity'];
const lastRound = (s) => {
  const r = s.tests?.length ? s.tests[s.tests.length - 1] : null;
  return r && CHECKS.some((c) => r[c]) ? r : null;
};
const inLast = (s, key, total) => {
  const r = lastRound(s);
  if (!r) return total;
  return CHECKS.reduce((n, c) => n + (r[c]?.[key] ?? 0), 0);
};
export const finalWarnings = (s) => inLast(s, 'warnings', s.findings.kept.warnings);
export const finalDropped = (s) => inLast(s, 'dropped', s.findings.dropped.total);

const disagreements = (s) => {
  const i = s.shadow?.integrity;
  return i ? i.only_script + i.only_llm : null;
};

// The hard signals. Calls, tokens and fix rounds are shown but never decide.
export function judge(base, now) {
  const signals = [];
  if (now.status !== 'complete') signals.push(`the run did not complete (status ${now.status})`);
  if (now.findings.unresolved > 0) signals.push(`${now.findings.unresolved} error(s) remain at the end`);
  const pages = new Map((now.pages ?? []).map((p) => [p.name, p.bytes]));
  for (const p of base.pages ?? []) {
    if (!p.bytes) continue;
    const bytes = pages.get(p.name);
    if (!bytes) signals.push(`page ${p.name} is missing`);
    else if (bytes < p.bytes / 2) signals.push(`page ${p.name} is under half its size (${bytes} bytes, was ${p.bytes})`);
  }
  const before = disagreements(base);
  const after = disagreements(now);
  if (before === 0 && after > 0) signals.push(`the script and LLM integrity checks agreed before and now differ (${after})`);
  if (rose(finalWarnings(base), finalWarnings(now))) signals.push(`warnings in the last round rose from ${finalWarnings(base)} to ${finalWarnings(now)}`);
  if (rose(finalDropped(base), finalDropped(now))) signals.push(`dropped findings in the last round rose from ${finalDropped(base)} to ${finalDropped(now)}`);
  return { verdict: signals.length ? 'worse' : 'not worse', signals };
}

const num = (n) => (n === null || n === undefined ? 'n/a' : n);
const kb = (n) => (n === null || n === undefined ? 'missing' : `${n}`);

export function rows(base, now) {
  const pageNames = [...new Set([...(base.pages ?? []), ...(now.pages ?? [])].map((p) => p.name))];
  const bytes = (s, name) => kb((s.pages ?? []).find((p) => p.name === name)?.bytes);
  const d = (s) => disagreements(s);
  return [
    ['status', base.status, now.status],
    ['provider / standard model', `${base.providers.primary} / ${base.providers.models.standard.join(', ')}`, `${now.providers.primary} / ${now.providers.models.standard.join(', ')}`],
    ['errors left at the end', base.findings.unresolved, now.findings.unresolved],
    ['warnings in the last round', finalWarnings(base), finalWarnings(now)],
    ['warnings, all rounds added up', base.findings.kept.warnings, now.findings.kept.warnings],
    ['findings dropped in the last round', finalDropped(base), finalDropped(now)],
    ['findings dropped, all rounds added up', base.findings.dropped.total, now.findings.dropped.total],
    ['test rounds', base.tests.length, now.tests.length],
    ['fix rounds', base.fix.rounds, now.fix.rounds],
    ['calls', base.calls.total, now.calls.total],
    ['tokens in', num(base.calls.tokens_in), num(now.calls.tokens_in)],
    ['tokens out', num(base.calls.tokens_out), num(now.calls.tokens_out)],
    ['seconds', Math.round(base.duration_ms / 1000), Math.round(now.duration_ms / 1000)],
    ['integrity: script vs LLM differences', num(d(base)), num(d(now))],
    ...pageNames.map((name) => [`page ${name} (bytes)`, bytes(base, name), bytes(now, name)]),
  ];
}

export function render(base, now, result) {
  const files = changedFiles(base, now);
  const list = (title, items) => (items.length ? [`**${title}:**`, ...items.map((i) => `- \`${i}\``), ''] : []);
  const table = [
    '| | Baseline | This run |',
    '|---|---|---|',
    `| session | ${base.session} | ${now.session} |`,
    `| instructions (combined hash) | ${base.instructions.combined.slice(0, 12)} | ${now.instructions.combined.slice(0, 12)} |`,
    ...rows(base, now).map(([name, a, b]) => `| ${name} | ${a} | ${b} |`),
  ];
  return [
    '# Did it get worse?',
    '',
    `Verdict: **${result.verdict}**`,
    '',
    ...(result.signals.length ? ['Signals:', ...result.signals.map((s) => `- ${s}`), ''] : ['No hard signal. Calls, tokens and fix rounds are shown but never decide the verdict.', '']),
    'One run on each side cannot prove a change helped or hurt, because a single run varies. "Worse" means look closer. "Not worse" means no hard signal.',
    '',
    '## Instruction files that differ',
    '',
    ...list('Changed', files.changed),
    ...list('Added', files.added),
    ...list('Removed', files.removed),
    ...(files.changed.length + files.added.length + files.removed.length ? [] : ['None listed. The combined hashes differ, so a file that is not in both lists changed.', '']),
    '## Numbers',
    '',
    ...table,
    '',
  ].join('\n');
}

// The notes the developer typed, kept when the verdict is written again.
export function writeVerdict(file, text) {
  let notes = `${NOTES}\n\n`;
  if (existsSync(file)) {
    const old = readFileSync(file, 'utf8');
    const at = old.indexOf(NOTES);
    if (at !== -1) notes = old.slice(at);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${text}\n${notes.endsWith('\n') ? notes : `${notes}\n`}`);
}

export function run(argv, { out = console.log } = {}) {
  const args = { repo: path.resolve(HERE, '..'), session: null, baseline: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--repo') args.repo = path.resolve(argv[++i]);
    else if (argv[i] === '--baseline') args.baseline = argv[++i];
    else args.session = argv[i];
  }
  const logs = process.env.VERITY_LOG_DIR ? path.resolve(process.env.VERITY_LOG_DIR) : path.join(args.repo, 'logs');
  const all = loadSummaries(logs);
  const name = (v) => path.basename(v ?? '');
  const now = args.session ? all.find((s) => s.session === name(args.session)) : all[all.length - 1];
  const why = whyNotComparable(now);
  if (why) { out(`No comparison: ${why}.`); return 2; }
  let base;
  if (args.baseline) {
    base = all.find((s) => s.session === name(args.baseline));
    const bad = whyNotComparable(base);
    if (bad) { out(`No comparison: the named baseline cannot be used, ${bad}.`); return 2; }
  } else {
    base = pickBaseline(all, now);
    if (!base) { out('No baseline yet: no earlier complete run of this project used the same provider and model with different instruction files.'); return 2; }
  }
  const result = judge(base, now);
  const text = render(base, now, result);
  const file = path.join(logs, now.session, 'verdict.md');
  writeVerdict(file, text);
  out(text);
  out(`Written to ${file}`);
  return result.verdict === 'worse' ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = run(process.argv.slice(2));
}
