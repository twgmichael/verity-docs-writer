// The check every scan runs before a file is sent to a provider. No setting or
// answer overrides it. It matches patterns, so it cannot catch every secret.

import { scanText } from './sweep.mjs';

// Findings of the repository scanner that are not secrets.
const NOT_SECRET = /private term|home path|private IP|email/;

export function secretReason(name, text) {
  return scanText(name, text).some((f) => !NOT_SECRET.test(f.label)) ? 'may hold a secret' : null;
}

// Splits files into those safe to send and a record of those held back.
export function holdSecrets(files) {
  const safe = [];
  const held = [];
  for (const file of files) {
    const reason = secretReason(file.relPath, file.content);
    if (reason) held.push({ path: file.relPath, reason });
    else safe.push(file);
  }
  return { safe, held };
}
