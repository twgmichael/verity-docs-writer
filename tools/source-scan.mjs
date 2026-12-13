// Reads source files in batches with one scanner prompt. It sends source files
// to the model provider, so anything that looks like a secret or data is left
// out. No setting changes that. The size and count limits can be changed.

import { countOf } from './pages.mjs';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { bundle, listFiles } from './files.mjs';
import { DEFAULT_LIMITS, SETTINGS, describeLimits, limitSettings } from './limits.mjs';
import { languageOf, languageShares, majorLanguage } from './language.mjs';
import { secretReason } from './safety.mjs';

const SECRET_NAME = /(^|\/)(id_rsa|id_ed25519|credentials|secrets?)(\.|$)|\.(pem|key|p12|pfx|keystore)$/i;
const NOT_SOURCE = /\.(lock|csv|tsv|log|map|dump|bak)$|(^|\/)package-lock\.json$|\.min\./i;
const TEST_FOLDER = /(^|\/)(tests?|specs?|__tests__|e2e)\//i;
const TEST_NAME = /([._-](test|spec)\.|(^|\/)test_|[a-z0-9]Tests?\.)[^/]*$/;
// Keeps one request a sensible size when large files are allowed.
const BATCH_BYTES = 800 * 1024;

const isTest = (rel) => TEST_FOLDER.test(rel) || TEST_NAME.test(rel);

// The project's major language, worked out once for each project folder.
const majors = new Map();
const majorFor = (root) => {
  if (!majors.has(root)) majors.set(root, majorLanguage(languageShares(root)));
  return majors.get(root);
};

// A plugin narrows the scan with these. The defaults read any source code.
const ANY_SOURCE = {
  output: 'source.json',
  prompt: 'source-scanner',
  match: () => true,
  otherReason: null,
  clean: (rel, text) => text,
  secret: secretReason,
};

// Why a file is never sent, whatever the limits are, or null. "other" marks a
// file that is simply not this plugin's to read.
function leftOut(root, rel, { match, otherReason, secret, clean, majorOnly }) {
  if (SECRET_NAME.test(rel)) return { reason: 'looks like a key or credential file' };
  if (NOT_SOURCE.test(rel)) return { reason: 'not source code' };
  const content = readFileSync(path.join(root, rel));
  if (content.includes(0)) return { reason: 'binary' };
  const text = content.toString('utf8');
  if (!match(rel, text)) return { reason: otherReason, other: true };
  // Only the major language is documented. Other code is listed, not read.
  if (majorOnly) {
    const major = majorFor(root);
    const language = languageOf(rel, text.split('\n', 1)[0]);
    if (language && major && language !== major) return { reason: `${language} code, not ${major}: only ${major} is documented`, other: true };
  }
  // What would be sent, so a plugin that strips the data from SQL can read it.
  const sent = clean(rel, text);
  if (sent !== text && !sent.trim()) return { reason: 'nothing left to read after data is removed' };
  if (/\bINSERT\s+INTO\b/i.test(sent) && /\.sql$/i.test(rel)) return { reason: 'database dump' };
  const reason = secret(rel, text);
  return reason ? { reason } : null;
}

// Sorts the project's files into those to read, those over a limit and those
// never sent. Application code comes before tests, so a limit cuts tests first.
function pick(root, limits, options) {
  const picked = { files: [], overCount: [], tooLarge: [], skipped: [], other: [] };
  const all = listFiles(root);
  for (const rel of [...all.filter((r) => !isTest(r)), ...all.filter(isTest)]) {
    const out = leftOut(root, rel, options);
    if (out) {
      picked[out.other ? 'other' : 'skipped'].push(out.other ? { path: rel, reason: out.reason, other: true } : { path: rel, reason: out.reason });
      continue;
    }
    const bytes = statSync(path.join(root, rel)).size;
    const file = { relPath: rel, bytes };
    if (bytes > limits.fileKb * 1024) picked.tooLarge.push(file);
    else if (picked.files.length >= limits.files) picked.overCount.push(file);
    else picked.files.push(file);
  }
  return picked;
}

function batches(files, size) {
  const out = [];
  let bytes = 0;
  for (const file of files) {
    if (!out.length || out.at(-1).length >= size || bytes + file.bytes > BATCH_BYTES) {
      out.push([]);
      bytes = 0;
    }
    out.at(-1).push(file);
    bytes += file.bytes;
  }
  return out;
}

const kb = (files) => Math.ceil(files.reduce((sum, f) => sum + f.bytes, 0) / 1024);

// Says what the limits are and, with someone there, lets them change them.
export async function chooseLimits(pickFiles, root, { env, saved, prompt }) {
  const set = limitSettings(env);
  const limits = { ...DEFAULT_LIMITS, ...saved, ...set };
  const picked = pickFiles(root, limits);
  console.log(`  Safety limits: ${describeLimits(limits)}. To change them, set ${SETTINGS.files} or ${SETTINGS.fileKb} in .env.`);
  console.log(`  ↳ within limits: ${picked.files.length} files, about ${kb(picked.files)} KB`);
  const cut = picked.overCount.length + picked.tooLarge.length;
  if (!cut) return { limits, picked };
  console.log(`  ↳ left out by the limits: ${picked.overCount.length} over the file count, ${picked.tooLarge.length} too large (about ${kb([...picked.overCount, ...picked.tooLarge])} KB)`);
  // A limit the user set, or already chose for this run, is not asked about again.
  if (!prompt || saved || Object.keys(set).length) return { limits, picked };

  const answer = (await prompt('  Press Enter to keep the limits, type "all" to read everything, or "stop": ')).trim().toLowerCase();
  if (answer === 'stop') {
    throw Object.assign(new Error('Stopped before any request was made.'), { stopped: true });
  }
  if (answer !== 'all') return { limits, picked };
  const lifted = { files: Infinity, fileKb: Infinity };
  return { limits: lifted, picked: pickFiles(root, lifted) };
}

function addResult(merged, result) {
  for (const key of ['languages', 'components', 'entry_points', 'data', 'dependencies']) merged[key].push(...(result[key] || []));
  merged.languages = [...new Set(merged.languages)];
  merged.dependencies = [...new Map(merged.dependencies.map((d) => [d.name, d])).values()];
}

export function sourceScan(overrides = {}) {
  const options = { ...ANY_SOURCE, ...overrides };
  const { output, prompt: scanner, clean } = options;
  const progressName = output.replace(/\.json$/, '-progress.json');
  const pickFiles = (root, limits = DEFAULT_LIMITS) => pick(root, limits, options);

  async function scan({ root, step, ask, load, save, rescan, batchSize, prompt = null, env = process.env }) {
    // Progress is saved after every batch, so a resumed run reads only what is left.
    const progress = await load(progressName) ?? {
      read: [], limits: null,
      results: { languages: [], components: [], entry_points: [], data: [], dependencies: [] },
    };
    // JSON has no Infinity, so a lifted limit is saved as "all".
    const saved = progress.limits && Object.fromEntries(Object.entries(progress.limits).map(([k, v]) => [k, v === 'all' ? Infinity : v]));
    const done = new Set(progress.read);
    const unread = (files) => files.filter((f) => !done.has(f.relPath));

    const previous = await load(output);
    // A finished scan is reopened only if the limits now let in files it missed.
    if (previous && !unread(pickFiles(root, { ...DEFAULT_LIMITS, ...saved, ...limitSettings(env) }).files).length) {
      await step(output, async () => previous);
      return;
    }

    const chosen = await chooseLimits(pickFiles, root, { env, saved, prompt });
    let { limits, picked } = chosen;
    if (previous) await rescan(output);

    await step(output, async () => {
      const remember = () => save(progressName, {
        ...progress,
        read: [...done],
        limits: Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, v === Infinity ? 'all' : v])),
      });
      const read = async (files) => {
        const groups = batches(unread(files), batchSize);
        for (const [i, group] of groups.entries()) {
          const loaded = group.map((f) => ({ ...f, content: clean(f.relPath, readFileSync(path.join(root, f.relPath), 'utf8')) }));
          addResult(progress.results, await ask(scanner, `batch ${i + 1} of ${groups.length}`, [bundle(loaded)]));
          for (const f of group) done.add(f.relPath);
          await remember();
        }
      };

      await remember();
      await read(picked.files);
      if (picked.overCount.length && prompt) {
        const answer = (await prompt(`  Reached the ${limits.files} file limit with ${picked.overCount.length} files left. Type "continue" to read them, or press Enter to finish without them: `)).trim().toLowerCase();
        if (answer === 'continue') {
          limits = { ...limits, files: Infinity };
          picked = pickFiles(root, limits);
          await read(picked.files);
        }
      }

      const notRead = [
          ...picked.skipped,
        ...picked.other,
        ...picked.tooLarge.map((f) => ({ path: f.relPath, reason: `over the ${limits.fileKb} KB file limit` })),
        ...picked.overCount.map((f) => ({ path: f.relPath, reason: `over the ${limits.files} file limit` })),
      ].filter((f) => !done.has(f.path));
      console.log(`  ↳ source files: ${done.size} read, ${notRead.length} not read`);
      return { ...progress.results, files_read: done.size, read_paths: [...done], files_skipped: notRead };
    });
  }

  // What will be held back for safety, known before any request.
  async function preview(root) {
    return pickFiles(root, { files: Infinity, fileKb: Infinity }).skipped;
  }

  // A page with nothing on it is left out.
  async function skipPage(page, load) {
    const key = { 'Components.md': 'components', 'Entry-Points.md': 'entry_points', 'Data.md': 'data' }[page];
    return Boolean(key) && !(await load(output))?.[key]?.length;
  }

  // Plugins built on this scan apply the shared file limits; the summary lists them.
  // The counts shown on the home page, from the scan results.
  async function homeCounts(load) {
    const result = await load(output);
    if (!result) return [];
    const count = (key) => result[key]?.length ?? 0;
    return [
      ['Components', countOf(count('components'), 'component')],
      ['Entry-Points', countOf(count('entry_points'), 'entry point')],
      ['Data', countOf(count('data'), 'data item')],
    ];
  }

  return { pickFiles, scan, preview, skipPage, homeCounts, usesLimits: true };
}
