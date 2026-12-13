#!/usr/bin/env node
// Are the instruction files committed? Run it before a run.
//
// A tool for people developing Verity. It asks git (read-only: git status)
// which of the instruction files differ from the last commit, lists them, and asks
// whether to go on. It writes nothing and runs no git command that writes.
//
//   node dev-tools/check.mjs [--repo <folder>] [--plugins laravel,laravel-nova]
//
// --repo defaults to the folder this tool lives in.
//
// Without --plugins it checks the files of every plugin, since the run's plugins are
// not known before it starts. Exit codes: 0 go on (clean, unknown, or said yes, or
// nobody to ask), 1 the developer said no.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const STATES = { '??': 'untracked', A: 'added', D: 'deleted', R: 'renamed', U: 'conflicted' };

// "XY path" lines from `git status --porcelain`.
export function parseStatus(text) {
  return text.split('\n').filter(Boolean).map((line) => {
    const code = line.slice(0, 2);
    const file = line.slice(3).replace(/^"|"$/g, '').replace(/^.* -> /, '');
    const key = code === '??' ? '??' : [...code.trim()].find((c) => STATES[c]) ?? 'modified';
    return { path: file, state: STATES[key] ?? 'modified' };
  });
}

// Read-only. { known: false } when git is missing or the folder is not a repository.
export function dirtyFiles(repo, files, git = defaultGit) {
  const found = git(repo, ['status', '--porcelain', '--', ...files]);
  if (found.error || found.status !== 0) return { known: false, files: [] };
  return { known: true, files: parseStatus(found.stdout) };
}

function defaultGit(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}

export async function run(argv, { git = defaultGit, ask = null, out = console.log, interactive = Boolean(process.stdin.isTTY) } = {}) {
  const args = { repo: path.resolve(HERE, '..'), plugins: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--repo') args.repo = path.resolve(argv[++i]);
    else if (argv[i] === '--plugins') args.plugins = argv[++i].split(',').filter(Boolean);
  }
  const { instructionFiles } = await import(pathToFileURL(path.join(args.repo, 'tools', 'instructions.mjs')).href);
  const plugins = args.plugins ?? readdirSync(path.join(args.repo, 'plugins'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const result = dirtyFiles(args.repo, instructionFiles(args.repo, plugins), git);
  if (!result.known) { out('Instruction files: unknown (git is not available here, or this is not a repository). Going on.'); return 0; }
  if (!result.files.length) { out('Instruction files: all committed.'); return 0; }
  out(`Instruction files that are not committed (${result.files.length}):`);
  for (const f of result.files) out(`  ${f.state.padEnd(9)} ${f.path}`);
  if (!interactive) { out('Going on: nobody is at the terminal to ask.'); return 0; }
  const answer = ask ? await ask('Continue? (Y/n) ') : await prompt('Continue? (Y/n) ');
  if (/^\s*n/i.test(answer)) { out('Stopped.'); return 1; }
  return 0;
}

async function prompt(question) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { return await terminal.question(question); } finally { terminal.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2));
}
