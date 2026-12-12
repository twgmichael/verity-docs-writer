// One folder per run. Drafts go to drafts/<run-id>/, and that run's manifests,
// checkpoints and test reports to state/{output,doc-tests}/<project>/<run-id>/.
// The run id is <repo-folder-name>-YYYYMMDD-HHMM unless --out names it.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function parseRunArgs(argv) {
  const found = { repo: null, out: null, resume: null };
  for (let i = 0; i < argv.length; i += 1) {
    const match = argv[i].match(/^--(repo|out|resume|plugin)(?:=(.*))?$/);
    if (!match) continue;
    const [, name, inline] = match;
    const value = inline ?? argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    found[name] = value;
  }
  if (found.out && found.resume) throw new Error('use --out or --resume, not both');
  return found;
}

export function folderStamp(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
}

function folderName(value) {
  const name = value.replace(/^drafts[\\/]/, '').replace(/[\\/]+$/, '');
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
    throw new Error(`not a folder name under drafts/: ${value}`);
  }
  return name;
}

function resumeRun(root, repoPath, name) {
  const outputs = path.join(root, 'state', 'output');
  const records = (existsSync(outputs) ? readdirSync(outputs) : [])
    .map((slug) => ({ slug, file: path.join(outputs, slug, name, 'run.json') }))
    .filter((r) => existsSync(r.file))
    .map((r) => ({ slug: r.slug, ...JSON.parse(readFileSync(r.file, 'utf8')) }));
  if (!records.length) throw new Error(`nothing to resume: no saved run named ${name}`);
  if (!records.some((r) => r.repo === repoPath)) throw new Error(`run ${name} belongs to a different repository`);
  mkdirSync(path.join(root, 'drafts', name), { recursive: true });
  return { id: name, resumed: true };
}

export function openRun({ root, repoPath, slug, out = null, resume = null, now = new Date() }) {
  if (resume) return resumeRun(root, repoPath, folderName(resume));

  const drafts = path.join(root, 'drafts');
  const stateOf = (id) => path.join(root, 'state', 'output', slug, id);
  mkdirSync(drafts, { recursive: true });

  let id;
  if (out) {
    id = folderName(out);
    const target = path.join(drafts, id);
    if (existsSync(target) && readdirSync(target).length) throw new Error(`drafts/${id} already has files`);
    // Old state under this name would be reused instead of a fresh scan.
    if (existsSync(stateOf(id))) throw new Error(`a run named ${id} exists: use --resume ${id}, or another name`);
    mkdirSync(target, { recursive: true });
  } else {
    const base = `${path.basename(repoPath)}-${folderStamp(now)}`;
    for (let n = 1; !id; n += 1) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (existsSync(stateOf(candidate))) continue;
      try {
        // Fails if the folder exists, so two runs never share one.
        mkdirSync(path.join(drafts, candidate));
        id = candidate;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
  }

  mkdirSync(stateOf(id), { recursive: true });
  const record = { repo: repoPath, folder: id, startedAt: now.toISOString() };
  writeFileSync(path.join(stateOf(id), 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
  return { id, resumed: false };
}

// Returns the absolute path if this phase may write it, and throws otherwise.
export function assertWriteAllowed(root, relPath, phase, { slug, id }) {
  const drafts = ['drafts', id];
  const manifests = ['state', 'output', slug, id];
  const reports = ['state', 'doc-tests', slug, id];
  const allowed = { discovery: [manifests], write: [drafts], test: [reports], fix: [drafts, reports] }[phase] ?? [];
  // Resolve first, so "drafts/<id>/../x" is judged by where it really lands.
  const target = path.resolve(root, relPath);
  if (!allowed.some((dir) => target.startsWith(path.resolve(root, ...dir) + path.sep))) {
    throw new Error(`write_file denied for phase '${phase}': ${relPath}`);
  }
  return target;
}

// Notes this session in the run's run.json, and returns the session that came
// before it, or null for the first. A resumed run is a new session.
export function recordSession(root, slug, id, session) {
  const file = path.join(root, 'state', 'output', slug, id, 'run.json');
  const record = JSON.parse(readFileSync(file, 'utf8'));
  const sessions = record.sessions ?? [];
  writeFileSync(file, `${JSON.stringify({ ...record, sessions: [...sessions, session] }, null, 2)}\n`);
  return sessions.at(-1) ?? null;
}
