// Safety limits on how much source is sent to a provider. They contain cost,
// time and context size. They never affect what is skipped for safety.

export const DEFAULT_LIMITS = { files: 200, fileKb: 100 };
export const SETTINGS = { files: 'VERITY_MAX_FILES', fileKb: 'VERITY_MAX_FILE_KB' };

function parse(name, text) {
  if (text.toLowerCase() === 'all') return Infinity;
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`${name} must be a whole number above 0, or "all", not "${text}"`);
  return Number(text);
}

// Only the limits the user set, so a blank setting falls back to the default.
export function limitSettings(env) {
  const set = {};
  for (const [key, name] of Object.entries(SETTINGS)) {
    const text = String(env[name] ?? '').trim();
    if (text) set[key] = parse(name, text);
  }
  return set;
}

export const describeLimits = ({ files, fileKb }) => [
  files === Infinity ? 'any number of files' : `up to ${files} files`,
  fileKb === Infinity ? 'any file size' : `${fileKb} KB per file`,
].join(', ');
