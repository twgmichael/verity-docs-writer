// Copies everything a command prints into its session's log, with a timestamp on
// each line. A session is one run of one piece of work: a pipeline run, or one
// git hook with every command it runs. Sessions never share files; the commands
// inside one session add to its session.log. Logs live in logs/<session>/
// (git-ignored) and may name the scanned project, so never commit or share them
// without reading them first. VERITY_LOG_DIR overrides the folder, and
// VERITY_SESSION names the session a command joins.

import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SECRETS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /(?:gh[pousr]_|github_pat_|npm_)[A-Za-z0-9_]{20,}/g,
  /(?:AKIA|ASIA)[A-Z0-9]{16}/g,
  /AIza[A-Za-z0-9_-]{35}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(?<=Bearer )[A-Za-z0-9._~+/-]{16,}=*/g,
];

export const LOG_DIR = process.env.VERITY_LOG_DIR || path.join(ROOT, 'logs');

export function redact(text) {
  return SECRETS.reduce((out, re) => out.replace(re, '[redacted]'), String(text));
}

const two = (n) => String(n).padStart(2, '0');

// YYYYMMDD-HHMMSS in local time, the same clock the run folders use.
export function stamp(date = new Date()) {
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

// A session id that no folder in dir uses yet: time, kind and process id, then
// -2, -3 and so on. The folder is made by the first command that logs.
export function newSessionId(kind, dir = LOG_DIR) {
  const base = `${stamp()}-${kind}-${process.pid}`;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!existsSync(path.join(dir, id))) return id;
  }
}

// Starts a session, or joins one: a named session, else VERITY_SESSION, unless
// inherit is false. A new session is exported in VERITY_SESSION so that commands
// started from this one share it.
// A logging failure must never stop the command being logged.
export function startLog(source, { dir = LOG_DIR, kind = source, session = null, inherit = true } = {}) {
  const started = Date.now();
  const joined = session || (inherit ? process.env.VERITY_SESSION : '') || '';
  const id = /^[A-Za-z0-9._-]+$/.test(joined) ? joined : newSessionId(kind, dir);
  process.env.VERITY_SESSION = id;
  const sessionDir = path.join(dir, id);
  const file = path.join(sessionDir, 'session.log');
  let broken = false;

  const write = (level, text) => {
    if (broken) return;
    const prefix = `${new Date().toISOString()} ${source}[${process.pid}] ${level}`;
    const body = redact(text).split('\n').map((line) => `${prefix} ${line}\n`).join('');
    try {
      mkdirSync(sessionDir, { recursive: true });
      appendFileSync(file, body);
    } catch (err) {
      broken = true;
      process.stderr.write(`log: cannot write ${file}: ${err.code || err.message}\n`);
    }
  };

  for (const [method, level] of [['log', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']]) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      original(...args);
      write(level, format(...args));
    };
  }

  write('INFO', `start: ${process.argv.slice(2).join(' ')}`);
  process.on('exit', (code) => write('INFO', `end: exit=${code} after ${Date.now() - started}ms`));
  return { id, dir: sessionDir, file, write };
}
