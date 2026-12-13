// Advanced mode scan for Perl: one scanner over the Perl files.

import path from 'node:path';
import { secretReason } from '../../tools/safety.mjs';
import { sourceScan } from '../../tools/source-scan.mjs';
import { tableDefinitions } from '../../tools/sql.mjs';

const isSql = (rel) => /\.sql$/i.test(rel);

// Perl code, its dependency list, and SQL files (only their table definitions are sent).
const isRead = (rel, text) => /\.(pl|pm|cgi)$/i.test(rel) || isSql(rel) || path.basename(rel) === 'cpanfile'
  || (!path.extname(rel) && /^#!.*\bperl\b/.test(text));

// Forms of credential common in Perl, on top of the shared check.
const SECRETS = [
  // $db_pass = '...'; $config{secret} = "..."
  /[$@%]\w*(?:pass|pwd|secret|api_?key|token)\w*(?:\s*\{[^}]*\})?\s*=\s*(["'])(?!REDACTED\1)[^"'$\n]{3,}\1/i,
  /\{\s*["']?\w*(?:pass|pwd|secret|api_?key|token)\w*["']?\s*\}\s*=\s*(["'])(?!REDACTED\1)[^"'$\n]{3,}\1/i,
  // AuthPass => '...'
  /(?:pass|pwd|secret|api_?key|token)\w*["']?\s*=>\s*(["'])(?!REDACTED\1)[^"'$\n]{3,}\1/i,
  // DBI->connect($dsn, 'user', '...')
  /DBI\s*->\s*connect(?:_cached)?\s*\(\s*[^,]+,\s*[^,]+,\s*(["'])(?!REDACTED\1)[^"'$\n]+\1/,
];

const secret = (rel, text) => secretReason(rel, isSql(rel) ? tableDefinitions(text) : text)
  || (SECRETS.some((re) => re.test(text)) ? 'may hold a secret' : null);

// Text after __END__ or __DATA__ can hold data. Only documentation is kept. In an
// SQL file only the table definitions are kept.
export function withoutData(rel, text) {
  if (isSql(rel)) return tableDefinitions(text);
  const lines = text.split('\n');
  const end = lines.findIndex((line) => /^__(END|DATA)__\s*$/.test(line));
  if (end === -1) return text;
  let inPod = false;
  const pod = lines.slice(end + 1).filter((line) => {
    if (/^=[a-z]/.test(line)) inPod = !line.startsWith('=cut');
    return inPod;
  });
  return [...lines.slice(0, end), ...pod].join('\n');
}

export const { pickFiles, scan, preview, skipPage, homeCounts, usesLimits } = sourceScan({
  output: 'perl.json',
  prompt: 'perl-scanner',
  match: isRead,
  otherReason: 'not Perl or SQL',
  clean: withoutData,
  secret,
});
