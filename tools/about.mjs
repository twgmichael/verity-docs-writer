// The project's README, for the purpose of the project. A README that may hold
// a secret is not sent. Only the start of a long one is used.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { secretReason } from './safety.mjs';

const NAME = /^readme(?:\.(?:md|markdown|txt|rst))?$/i;
export const README_BYTES = 40 * 1024;

// { path, text }, { path, held }, or null when there is none.
export function findReadme(root) {
  let name;
  try {
    name = readdirSync(root).sort().find((n) => NAME.test(n) && statSync(path.join(root, n)).isFile());
  } catch {
    return null;
  }
  if (!name) return null;
  const buffer = readFileSync(path.join(root, name));
  if (buffer.includes(0)) return null;
  const text = buffer.toString('utf8');
  const held = secretReason(name, text);
  return held ? { path: name, held } : { path: name, text: text.slice(0, README_BYTES) };
}
