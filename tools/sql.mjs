// Keeps only the table definitions of an SQL file, so no row of data is sent.
// Comments, INSERT statements and COPY data blocks are dropped.

const DEFINITION = /^\s*(?:CREATE\s+(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMPORARY\s+|TEMP\s+)|UNLOGGED\s+)?TABLE|ALTER\s+TABLE)\b/i;

// Statements split on semicolons that are outside quotes and comments.
function statements(text) {
  const out = [];
  let current = '';
  let i = 0;
  const lineStart = () => /(?:^|\n)[ \t]*$/.test(current);
  while (i < text.length) {
    const c = text[i];
    const two = text.slice(i, i + 2);
    if (two === '--' || (c === '#' && lineStart())) {
      i = text.indexOf('\n', i);
      if (i === -1) break;
    } else if (two === '/*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      current += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\' && c !== '`') j += 2;
        else if (text[j] === c && text[j + 1] === c) j += 2;
        else if (text[j] === c) break;
        else j += 1;
      }
      current += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === ';') {
      out.push(current);
      current = '';
      i += 1;
    } else {
      current += c;
      i += 1;
    }
  }
  out.push(current);
  return out;
}

export function tableDefinitions(text) {
  // pg_dump style data blocks run from "COPY ... FROM stdin;" to a line holding "\.".
  let inCopy = false;
  const lines = text.split(/\r?\n/).filter((line) => {
    if (inCopy) {
      if (line === '\\.') inCopy = false;
      return false;
    }
    if (/^\s*COPY\s.+\sFROM\s+stdin\s*;?\s*$/i.test(line)) {
      inCopy = true;
      return false;
    }
    return true;
  });
  return statements(lines.join('\n'))
    .map((s) => s.trim())
    .filter((s) => DEFINITION.test(s))
    .map((s) => `${s};`)
    .join('\n\n');
}
