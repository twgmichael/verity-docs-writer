#!/usr/bin/env node
// Secret and private-information scanner. No dependencies; read-only.
//
//   node tools/sweep.mjs --staged            files staged for commit (pre-commit)
//   node tools/sweep.mjs --all               every tracked file
//   node tools/sweep.mjs --range <revs...>   every file and message in those commits
//   node tools/sweep.mjs --message <file>    a commit message (commit-msg)
//   node tools/sweep.mjs --dir [path]        a plain folder, no git needed
//
// --gate <NAME> runs the scan only when NAME=true is set in the environment or
// .env. The git hooks use it, so local scanning is opt-in. CI does not.
//
// Private terms (client, project and host names) are read from .sweep-private
// (git-ignored, one per line) and from SWEEP_PRIVATE_TERMS (newline or comma
// separated, for CI). Findings never print the matched text. Under CI (the CI
// variable is set), loading no private terms is a failure.
//
// Exit codes: 0 clean, 1 findings, 2 the scan could not be completed.

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLog } from './log.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRIVATE_FILE = '.sweep-private';
// A trailing `sweep:ok` silences only the rules marked `suppressible`.
const SUPPRESS = 'sweep:ok';

const RULES = [
  { label: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'API key (sk-)', re: /(?<![A-Za-z0-9_-])sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/ },
  { label: 'GitHub token', re: /(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/ },
  { label: 'AWS access key ID', re: /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/ },
  { label: 'Google API key', re: /AIza[A-Za-z0-9_-]{35}/ },
  { label: 'Slack token', re: /xox[abprs]-[A-Za-z0-9-]{10,}/ },
  { label: 'npm token', re: /npm_[A-Za-z0-9]{36}/ },
  { label: 'hardcoded credential', suppressible: true,
    re: /(?:password|passwd|secret|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["'](?!REDACTED["'])[^"'\s$<{]{6,}["']/i },
  // PHP and Ruby arrays. Validation rules and casts are not secrets.
  { label: 'hardcoded credential', suppressible: true,
    re: /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)(?:[_-]key)?["']?\]?\s*=>\s*["'](?!REDACTED["'])(?!(?:required|nullable|sometimes|confirmed|hashed|encrypted|current_password|string)\b)[^"'\s$<{|]{6,}["']/i },
  // A named setting and its value or fallback: define('X', '...'), env('X', '...').
  { label: 'hardcoded credential', suppressible: true,
    re: /\b(?:define|env|getenv)\s*\(\s*["']\w*(?:password|passwd|pwd|pass|secret|api_?key|access_?token|auth_?token|private_?key)(?:_key)?["']\s*(?:,|\)\s*\?:)\s*["'](?!REDACTED["'])[^"'\s$<{]{6,}["']/i },
  { label: 'user home path', suppressible: true,
    re: /(?:\/Users\/(?!Shared\/)|\/home\/|[A-Z]:\\Users\\)[A-Za-z0-9._-]+/ },
  { label: 'private IP address', suppressible: true,
    re: /(?<![\d.])(?:10\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3})\.\d{1,3}(?![\d.])/ },
  // The lookbehind keeps a very long line from being retried at every character.
  { label: 'email address', suppressible: true,
    re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?!(?:[A-Za-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|noreply\.github\.com|anthropic\.com)(?![A-Za-z0-9.-]))(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/ },
];

// Paths that must never be committed, whatever they contain.
const BLOCKED = [
  { label: 'environment file', re: /(^|\/)\.env(\.(?!example$)[^/]*)?$/ },
  { label: 'run state, drafts or logs', re: /^(state|drafts|logs)\// },
  { label: 'private terms file', re: /(^|\/)\.sweep-private$/ },
  { label: 'key or certificate file', re: /\.(pem|key|p12|pfx)$/i },
  // The prompt changelog is the one log kept in the repo. Its contents are still scanned.
  { label: 'log file', re: /\.log$/i, except: /^dev-tools\/PROMPTS\.log$/ },
];

export function parseTerms(text) {
  // Drop comment lines before splitting, so a comma in a comment adds no term.
  return String(text || '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .flatMap((line) => line.split(','))
    .map((t) => t.trim())
    .filter(Boolean);
}

export function loadTerms(root = ROOT, env = process.env) {
  const file = path.join(root, PRIVATE_FILE);
  const fromFile = existsSync(file) ? parseTerms(readFileSync(file, 'utf8')) : [];
  return [...new Set([...fromFile, ...parseTerms(env.SWEEP_PRIVATE_TERMS)])];
}

// Without terms no names are checked, so CI must not pass in that state.
export function termStatus(terms, env = process.env) {
  const inCi = Boolean(env.CI) && env.CI !== 'false';
  return { message: `sweep: ${terms.length} private term(s) loaded.`, fail: inCi && !terms.length };
}

// A setting from the environment, else from .env. An exported variable wins.
// Blank means not set.
export function setting(name, root = ROOT, env = process.env) {
  let value = env[name];
  const file = path.join(root, '.env');
  if (value === undefined && existsSync(file)) {
    const line = readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith(`${name}=`));
    value = line?.slice(name.length + 1);
  }
  return String(value ?? '').replace(/["']/g, '').trim();
}

// Anything but "true" means off.
export function isEnabled(name, root = ROOT, env = process.env) {
  return setting(name, root, env) === 'true';
}

export function scanText(name, text, terms = []) {
  const findings = [];
  const lowered = terms.map((t) => t.toLowerCase());
  text.split(/\r?\n/).forEach((line, i) => {
    const lower = line.toLowerCase();
    const term = lowered.findIndex((t) => lower.includes(t));
    // The term itself is private, so report its position in the list instead.
    if (term !== -1) findings.push({ name, line: i + 1, label: `private term #${term + 1}` });
    for (const rule of RULES) {
      if (rule.suppressible && line.includes(SUPPRESS)) continue;
      if (rule.re.test(line)) findings.push({ name, line: i + 1, label: rule.label });
    }
  });
  return findings;
}

export function scanFile(name, buffer, terms = []) {
  const posix = name.replace(/\\/g, '/');
  const findings = BLOCKED.filter((b) => b.re.test(posix) && !b.except?.test(posix))
    .map((b) => ({ name: posix, line: 0, label: `blocked path: ${b.label}` }));
  findings.push(...scanText(posix, posix, terms).map((f) => ({ ...f, line: 0, label: `${f.label} in file name` })));
  if (buffer.includes(0)) {
    findings.push({ name: posix, line: 0, label: 'binary file, cannot be scanned' });
    return findings;
  }
  findings.push(...scanText(posix, buffer.toString('utf8'), terms));
  return findings;
}

function realGit(args) {
  return execFileSync('git', args, { cwd: ROOT, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

const nulList = (buffer) => buffer.toString('utf8').split('\0').filter(Boolean);

// Scan the content git holds, not the working copy: they can differ.
export function scanStaged(terms, git = realGit) {
  return nulList(git(['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z']))
    .flatMap((f) => scanFile(f, git(['show', `:${f}`]), terms));
}

export function scanTracked(terms, git = realGit) {
  return nulList(git(['ls-files', '-z']))
    .flatMap((f) => scanFile(f, git(['show', `:${f}`]), terms));
}

// Each commit is scanned separately, so something added and later removed is
// still caught before it is pushed.
export function scanRange(revs, terms, git = realGit) {
  const commits = git(['rev-list', ...revs]).toString('utf8').split('\n').filter(Boolean);
  return commits.flatMap((sha) => {
    const short = sha.slice(0, 8);
    const message = git(['log', '-1', '--format=%B', sha]).toString('utf8');
    const files = nulList(git(['diff-tree', '--root', '-m', '--no-commit-id', '--name-only', '--diff-filter=ACMRT', '-r', '-z', sha]));
    return [
      ...scanMessage(`${short} (message)`, message, terms),
      ...[...new Set(files)].flatMap((f) =>
        scanFile(f, git(['show', `${sha}:${f}`]), terms).map((x) => ({ ...x, name: `${short}:${x.name}` }))),
    ];
  });
}

// Sign-off trailers carry the contributor's own address by design.
export function scanMessage(name, message, terms) {
  const body = message
    .split('\n')
    .map((l) => (/^(Signed-off-by|Co-Authored-By): [^<]+<[^<>]+>\s*$/i.test(l) || l.startsWith('#') ? '' : l))
    .join('\n');
  return scanText(name, body, terms);
}

const DIR_SKIP = new Set(['.git', 'node_modules', 'state', 'drafts', 'logs', '.DS_Store', '.env', PRIVATE_FILE, 'verity.pid']);

export function scanDir(dir, terms) {
  const findings = [];
  const walk = (abs) => {
    for (const entry of readdirSync(abs)) {
      if (DIR_SKIP.has(entry)) continue;
      const full = path.join(abs, entry);
      const stat = lstatSync(full);
      if (stat.isDirectory()) walk(full);
      else {
        const content = stat.isSymbolicLink() ? Buffer.from(readlinkSync(full)) : readFileSync(full);
        findings.push(...scanFile(path.relative(dir, full), content, terms));
      }
    }
  };
  walk(dir);
  return findings;
}

function main(argv) {
  const args = [...argv];
  const at = args.indexOf('--gate');
  if (at !== -1) {
    const [, name] = args.splice(at, 2);
    if (!name) throw new Error('--gate needs a variable name');
    if (!isEnabled(name)) {
      console.log(`sweep: off. Set ${name}=true in .env to enable it.`);
      return 0;
    }
  }
  const [mode, ...rest] = args;
  const terms = loadTerms();
  const status = termStatus(terms);
  console.log(status.message);
  if (!terms.length) console.warn('sweep: names will not be checked.');

  let findings;
  if (mode === '--staged') findings = scanStaged(terms);
  else if (mode === '--all') findings = scanTracked(terms);
  else if (mode === '--range' && rest.length) findings = scanRange(rest, terms);
  else if (mode === '--message' && rest.length) findings = scanMessage('commit message', readFileSync(rest[0], 'utf8'), terms);
  else if (mode === '--dir') findings = scanDir(path.resolve(rest[0] || ROOT), terms);
  else {
    console.error('usage: sweep.mjs --staged | --all | --range <revs...> | --message <file> | --dir [path]');
    return 2;
  }

  for (const f of findings) console.error(`${f.name}${f.line ? `:${f.line}` : ''}  ${f.label}`);
  if (findings.length) {
    console.error(`sweep: ${findings.length} finding(s). Nothing should be committed until they are fixed.`);
  }
  if (status.fail) {
    console.error(`sweep: failing in CI. Set SWEEP_PRIVATE_TERMS or add ${PRIVATE_FILE}.`);
    return 2;
  }
  if (findings.length) return 1;
  console.log('sweep: clean');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startLog('sweep');
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`sweep: could not complete the scan: ${err.message.split('\n')[0]}`);
    process.exitCode = 2;
  }
}
