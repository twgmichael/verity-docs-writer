#!/usr/bin/env node
// Starts a log session for a shell script, so every command the script runs
// writes into one session log. A git hook runs it once, first:
//
//   eval "$(node tools/session.mjs pre-commit)"
//
// It prints a line for the shell to run, and nothing if a session is already set
// or anything goes wrong. The session folder is made by the first command that logs.

import { newSessionId } from './log.mjs';

const kind = process.argv[2] || 'session';
try {
  if (!process.env.VERITY_SESSION && /^[a-z][a-z-]*$/.test(kind)) {
    console.log(`export VERITY_SESSION='${newSessionId(kind)}'`);
  }
} catch {
  // Logging must never stop a hook.
}
