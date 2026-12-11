#!/usr/bin/env node
// Adds a DCO sign-off to a commit message, for tools that cannot (GitHub Desktop).
// Off unless AUTO_SIGNOFF=true is set in the environment or .env. SIGNOFF_NAME
// and SIGNOFF_EMAIL there, if set, choose who signs. Reads git settings only. It edits the message file git hands to the hook, nothing else.
//
//   node tools/add-signoff.mjs <message-file> [source]    (prepare-commit-msg hook)

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSignedOff } from './check-dco.mjs';
import { isEnabled, setting } from './sweep.mjs';

const TRAILER = /^[A-Za-z][A-Za-z-]*: \S/;

// "Name <email> 1700000000 -0500" -> "Name <email>"
export function identity(raw) {
  const match = /^(.+? <[^<>\s@]+@[^<>\s@]+>)/.exec(String(raw).trim());
  return match ? match[1] : null;
}

// The message with a sign-off added above any trailing comment lines git adds.
export function withSignoff(message, who) {
  if (!who || isSignedOff(message)) return message;
  const lines = message.replace(/\s+$/, '').split('\n');
  let end = lines.length;
  while (end > 0 && /^#/.test(lines[end - 1])) end--;
  const body = lines.slice(0, end);
  const comments = lines.slice(end);
  while (body.length && !body.at(-1).trim()) body.pop();
  if (!body.length) return message;
  const last = body.slice(body.lastIndexOf('') + 1);
  if (!last.every((l) => TRAILER.test(l)) || last.length === body.length) body.push('');
  body.push(`Signed-off-by: ${who}`);
  return `${[...body, ...(comments.length ? ['', ...comments] : [])].join('\n')}\n`;
}

// The identity to sign with: SIGNOFF_NAME and SIGNOFF_EMAIL from the
// environment or .env, each falling back to git's own committer identity.
export function signer(env = process.env, root, git = realIdent) {
  const name = setting('SIGNOFF_NAME', root, env);
  const email = setting('SIGNOFF_EMAIL', root, env);
  if (name && email) return identity(`${name} <${email}>`);
  const own = /^(.+?) <([^<>\s@]+@[^<>\s@]+)>/.exec(git());
  if (!own) return null;
  return identity(`${name || own[1]} <${email || own[2]}>`);
}

function realIdent() {
  return execFileSync('git', ['var', 'GIT_COMMITTER_IDENT'], { encoding: 'utf8' });
}

function main([file, source]) {
  if (!file) {
    console.error('usage: add-signoff.mjs <message-file> [source]');
    return 2;
  }
  if (!isEnabled('AUTO_SIGNOFF')) return 0;
  if (source === 'merge' || source === 'squash') return 0;
  const who = signer();
  if (!who) {
    console.error('add-signoff: set user.name and user.email in git first.');
    return 1;
  }
  const before = readFileSync(file, 'utf8');
  const after = withSignoff(before, who);
  if (after !== before) writeFileSync(file, after);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`add-signoff: ${err.message.split('\n')[0]}`);
    process.exitCode = 2;
  }
}
