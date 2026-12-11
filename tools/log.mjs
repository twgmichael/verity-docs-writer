// Copies everything a command prints into a daily log file, with a timestamp on
// each line. Logs live in logs/ (git-ignored) and may name the scanned
// project, so never commit or share them without reading them first.
// VERITY_LOG_DIR overrides the folder.

import { appendFileSync, mkdirSync } from 'node:fs';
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

// A logging failure must never stop the command being logged.
export function startLog(source, { dir = LOG_DIR } = {}) {
  const started = Date.now();
  const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}.log`);
  let broken = false;

  const write = (level, text) => {
    if (broken) return;
    const prefix = `${new Date().toISOString()} ${source}[${process.pid}] ${level}`;
    const body = redact(text).split('\n').map((line) => `${prefix} ${line}\n`).join('');
    try {
      mkdirSync(dir, { recursive: true });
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
  return { file, write };
}
