import fs from 'node:fs/promises';
import { findReadme } from './tools/about.mjs';
import { reviewReport } from './tools/findings.mjs';
import { dropEmptyTables, setCountsTable, stripUnreadList } from './tools/pages.mjs';
import { addSkipped, notReadPage, withoutSkipped, worthListing } from './tools/skipped.mjs';
import { createInterface } from 'node:readline/promises';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import { configureProviders, createLlm } from './tools/llm.mjs';
import { hashInstructions } from './tools/instructions.mjs';
import { leftOutFolders, listFiles } from './tools/files.mjs';
import { describeShares, languageShares } from './tools/language.mjs';
import { cutEntries, planLimits } from './tools/limit-plan.mjs';
import { chooseLimits } from './tools/source-scan.mjs';
import { redact, startLog } from './tools/log.mjs';
import { checkIntegrity, compareFindings } from './tools/check-integrity.mjs';
import { createSummary } from './tools/summary.mjs';
import { DEFAULT_LIMITS, limitSettings } from './tools/limits.mjs';
import { discover, loadPlugins } from './tools/discover.mjs';
import { assertWriteAllowed, openRun, parseRunArgs, recordSession } from './tools/run-folders.mjs';

// One pipeline launch is one session. A background child joins its parent's.
const SESSION = startLog('verity', { kind: 'pipeline', inherit: false, session: process.env.VERITY_BACKGROUND_SESSION });
const SUMMARY = createSummary({ session: SESSION.id, command: 'pipeline', dir: SESSION.dir });

// Load .env from the Verity root if present (no external dependency needed)
{
  const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '.env');
  try {
    const envText = await fs.readFile(envPath, 'utf8');
    for (const line of envText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (key && !(key in process.env)) process.env[key] = val;
    }
  } catch {
    // No .env file — rely on shell environment
  }
}

const execFileAsync = promisify(execFile);

const VERITY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const VERITY_SELF = fileURLToPath(import.meta.url);
const PID_PATH = path.join(VERITY_ROOT, 'verity.pid');

// Repo-slug namespacing (Gap A): every project gets its own checkpoint/output/drafts/
// doc-tests subtree, keyed by a slug derived from the resolved --repo path. Set once in
// main() before Phase 1 runs; every path-building helper below reads it from here rather
// than taking it as a parameter, so call sites elsewhere in the file don't all need to
// thread it through. Without this, a second --repo run silently reuses the first project's
// checkpoints/manifests instead of scanning fresh.
let REPO_SLUG = null;
// Set with it: the folder name of this run (see tools/run-folders.mjs).
let RUN_ID = null;

function deriveRepoSlug(resolvedProjectRoot) {
  const base = path.basename(resolvedProjectRoot)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
  const hash = crypto.createHash('sha256').update(resolvedProjectRoot).digest('hex').slice(0, 8);
  return `${base}-${hash}`;
}

function requireRepoSlug() {
  if (!REPO_SLUG) throw new Error('REPO_SLUG accessed before it was set — resolve --repo in main() first.');
  return REPO_SLUG;
}

function requireRunId() {
  if (!RUN_ID) throw new Error('RUN_ID accessed before the run folder was opened.');
  return RUN_ID;
}

// Per-project output roots. Every stateful path in the pipeline (checkpoints, discovery
// manifests, wiki drafts, test reports) is built from one of these three instead of a
// literal 'state/output/...' etc., so two different --repo runs never collide.
function outputPath(...segments) {
  return path.join(VERITY_ROOT, 'state/output', requireRepoSlug(), requireRunId(), ...segments);
}
function docTestsPath(...segments) {
  return path.join(VERITY_ROOT, 'state/doc-tests', requireRepoSlug(), requireRunId(), ...segments);
}
function wikiDraftPath(...segments) {
  return path.join(VERITY_ROOT, 'drafts', requireRunId(), ...segments);
}

// Background mode: node run-verity.mjs --background (or -b)
// Spawns a detached child and exits immediately. The child writes to this session's
// log, so one run has one session.
{
  const args = process.argv.slice(2);
  const bgIdx = args.findIndex(a => a === '--background' || a === '-b');
  if (bgIdx !== -1) {
    const childArgs = args.filter((_, i) => i !== bgIdx);
    const child = spawn(process.execPath, [VERITY_SELF, ...childArgs], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, VERITY_BACKGROUND_SESSION: SESSION.id },
    });
    child.unref();
    await fs.writeFile(PID_PATH, String(child.pid), 'utf8');
    console.log('Verity running in background.');
    console.log(`  PID : ${child.pid}`);
    console.log(`  Log : tail -f ${path.relative(process.cwd(), SESSION.file)}`);
    console.log(`  Stop: kill ${child.pid}`);
    process.exit(0);
  }
}

const TOOL_RESULT_CHAR_LIMIT = Number.parseInt(process.env.VERITY_TOOL_RESULT_CHAR_LIMIT || '', 10) || 20000;
const MESSAGE_CHAR_BUDGET = Number.parseInt(process.env.VERITY_MESSAGE_CHAR_BUDGET || '', 10) || 200000;
const REQUEST_TIMEOUT_MS = Number.parseInt(process.env.VERITY_TIMEOUT_MS || '', 10) || 180000;
const VERITY_TOOL_LOGGING = String(process.env.VERITY_TOOL_LOGGING || '').toLowerCase() !== 'false';
const VERITY_KEEP_TOOL_RESULTS = Number.parseInt(process.env.VERITY_KEEP_TOOL_RESULTS || '', 10) || 6;
const VERITY_CHECKPOINTS_ENABLED = true;
const VERITY_RESET_CHECKPOINTS = false;
// How many times a tool-loop agent (runAgent) may fail and auto-retry with a clean slate,
// across process restarts, before it gives up and requires manual intervention.
const MAX_AGENT_ATTEMPTS = Number.parseInt(process.env.VERITY_MAX_AGENT_ATTEMPTS || '', 10) || 3;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function formatToolLog(toolName, toolInput) {
  if (!VERITY_TOOL_LOGGING) return '';
  try {
    if (toolName === 'read_file' || toolName === 'read_file_range') {
      const fp = String(toolInput.file_path || '');
      if (toolName === 'read_file_range') {
        const start = Number(toolInput.start_line);
        const count = Number(toolInput.line_count);
        return `tool_use: ${toolName} ${fp} [${start}:${start + count - 1}]`;
      }
      return `tool_use: ${toolName} ${fp}`;
    }
    if (toolName === 'list_dir') return `tool_use: ${toolName} ${String(toolInput.dir_path || '')}`;
    if (toolName === 'write_file') return `tool_use: ${toolName} ${String(toolInput.file_path || '')}`;
    if (toolName === 'bash') return `tool_use: ${toolName} ${String(toolInput.command || '')}`;
    return `tool_use: ${toolName}`;
  } catch {
    return `tool_use: ${toolName}`;
  }
}

function pruneOldToolResultsInPlace(messages, keepLastN) {
  if (!Number.isFinite(keepLastN) || keepLastN < 0) return;

  const toolResultIndexes = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const content = msg?.content;
    const isToolResult = msg?.role === 'user'
      && Array.isArray(content)
      && content.length === 1
      && content[0]?.type === 'tool_result'
      && isNonEmptyString(content[0]?.content);
    if (isToolResult) toolResultIndexes.push(i);
  }

  const toOmit = toolResultIndexes.slice(0, Math.max(0, toolResultIndexes.length - keepLastN));
  for (const idx of toOmit) {
    const msg = messages[idx];
    if (msg?.content?.[0]?.type === 'tool_result') {
      msg.content[0].content = '[[Tool result omitted to reduce prompt size. Re-run the tool with narrower scope.]]';
    }
  }
}

async function fileExists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function fileNonEmpty(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function writeToolCache({ agentFile, toolName, content }) {
  const safeAgent = path.basename(agentFile).replace(/[^a-zA-Z0-9_.-]/g, '_');
  const dir = outputPath('tool-cache', safeAgent);
  await ensureDir(dir);
  const fileName = `${Date.now()}-${toolName}.txt`;
  const abs = path.join(dir, fileName);
  await fs.writeFile(abs, content, 'utf8');
  return path.relative(VERITY_ROOT, abs).replace(/\\/g, '/');
}

function checkpointPathForAgent(agentFile) {
  const safeAgent = path.basename(agentFile).replace(/[^a-zA-Z0-9_.-]/g, '_');
  return outputPath('checkpoints', `${safeAgent}.json`);
}

function donePathForAgent(agentFile) {
  const safeAgent = path.basename(agentFile).replace(/[^a-zA-Z0-9_.-]/g, '_');
  return outputPath('checkpoints', `${safeAgent}.done`);
}

async function isAgentDone(agentFile) {
  return fileExists(donePathForAgent(agentFile));
}

async function markAgentDone(agentFile) {
  const abs = donePathForAgent(agentFile);
  await ensureDir(path.dirname(abs));
  await fs.writeFile(abs, new Date().toISOString(), 'utf8');
}

async function saveCheckpoint({ agentFile, state }) {
  if (!VERITY_CHECKPOINTS_ENABLED) return;
  const abs = checkpointPathForAgent(agentFile);
  await ensureDir(path.dirname(abs));
  await fs.writeFile(abs, JSON.stringify(state), 'utf8');
}

async function loadCheckpoint(agentFile) {
  if (!VERITY_CHECKPOINTS_ENABLED) return null;
  if (VERITY_RESET_CHECKPOINTS) return null;
  const abs = checkpointPathForAgent(agentFile);
  if (!(await fileExists(abs))) return null;
  try {
    const raw = await fs.readFile(abs, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function deleteCheckpoint(agentFile) {
  const abs = checkpointPathForAgent(agentFile);
  try {
    await fs.unlink(abs);
  } catch {
    // ignore
  }
}

// Failure state persists across process restarts (unlike a checkpoint, which is deleted on
// every failed attempt so the next attempt starts clean). This is what lets an unattended
// re-run tell "first time hitting this" apart from "already tried and gave up" without
// needing to inspect a stack trace.
function failureStatePathForAgent(agentFile) {
  const safeAgent = path.basename(agentFile).replace(/[^a-zA-Z0-9_.-]/g, '_');
  return outputPath('checkpoints', `${safeAgent}.failures.json`);
}

async function loadFailureState(agentFile) {
  const abs = failureStatePathForAgent(agentFile);
  if (!(await fileExists(abs))) return { count: 0, lastError: null, lastAt: null };
  try {
    const raw = JSON.parse(await fs.readFile(abs, 'utf8'));
    return {
      count: Number.isFinite(raw.count) ? raw.count : 0,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
      lastAt: typeof raw.lastAt === 'string' ? raw.lastAt : null,
    };
  } catch {
    return { count: 0, lastError: null, lastAt: null };
  }
}

async function recordFailureState(agentFile, { count, lastError }) {
  const abs = failureStatePathForAgent(agentFile);
  await ensureDir(path.dirname(abs));
  await fs.writeFile(abs, JSON.stringify({ count, lastError, lastAt: new Date().toISOString() }, null, 2), 'utf8');
}

async function clearFailureState(agentFile) {
  const abs = failureStatePathForAgent(agentFile);
  try {
    await fs.unlink(abs);
  } catch {
    // ignore
  }
}

function toolCacheKey(toolName, toolInput) {
  try {
    if (toolName === 'read_file') {
      return `file:${String(toolInput.file_path || '')}`;
    }
    if (toolName === 'read_file_range') {
      return `file:${String(toolInput.file_path || '')}`;
    }
    if (toolName === 'list_dir') {
      return `list_dir:${String(toolInput.dir_path || '')}`;
    }
    if (toolName === 'bash') {
      return `bash:${String(toolInput.command || '')}`;
    }
    return `${toolName}:${JSON.stringify(toolInput ?? {})}`;
  } catch {
    return `${toolName}`;
  }
}

function normalizeToolCache(raw) {
  if (!raw || typeof raw !== 'object') return new Map();
  const entries = Array.isArray(raw)
    ? raw
    : Object.entries(raw);

  const map = new Map();
  for (const [k, v] of entries) {
    if (typeof k !== 'string') continue;
    if (!v || typeof v !== 'object') continue;
    if (typeof v.cacheRelPath !== 'string') continue;
    map.set(k, {
      cacheRelPath: v.cacheRelPath,
      originalLength: typeof v.originalLength === 'number' ? v.originalLength : null,
    });
  }
  return map;
}

function truncateToolResult({ toolResultText, cacheRelPath }) {
  if (!isNonEmptyString(toolResultText)) return toolResultText;
  if (toolResultText.length <= TOOL_RESULT_CHAR_LIMIT) return toolResultText;

  const head = toolResultText.slice(0, TOOL_RESULT_CHAR_LIMIT);
  const footer = [
    '',
    `[[TRUNCATED tool output: ${toolResultText.length} chars; showing first ${TOOL_RESULT_CHAR_LIMIT} chars.]]`,
    cacheRelPath ? `[[FULL OUTPUT SAVED: ${cacheRelPath}]]` : '[[FULL OUTPUT NOT SAVED]]',
    '[[Ask for narrower output: use read_file_range, tighter grep/find, or add head/tail limits.]]',
  ].join('\n');
  return head + footer;
}

function estimateMessagesChars(messages) {
  try {
    return JSON.stringify(messages).length;
  } catch {
    let n = 0;
    for (const m of messages) n += String(m?.content ?? '').length;
    return n;
  }
}

function compactMessagesInPlace(messages) {
  let current = estimateMessagesChars(messages);
  if (current <= MESSAGE_CHAR_BUDGET) return;

  for (let i = 0; i < messages.length && current > MESSAGE_CHAR_BUDGET; i += 1) {
    const msg = messages[i];
    const content = msg?.content;
    const isToolResult = msg?.role === 'user'
      && Array.isArray(content)
      && content.length === 1
      && content[0]?.type === 'tool_result'
      && isNonEmptyString(content[0]?.content);

    if (!isToolResult) continue;
    content[0].content = '[[Tool result omitted to stay within message budget. Re-run the tool with narrower scope.]]';
    current = estimateMessagesChars(messages);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Extract the first complete JSON object from a string, ignoring any trailing content
function extractFirstJsonObject(text) {
  if (!text || !text.startsWith('{')) return text;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\' && inString) { escaped = true; continue; }
    if (c === '"') { inString = !inString; continue; }
    if (!inString) {
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return text.slice(0, i + 1); }
    }
  }
  return text;
}

// Prompt files name a tier (`model: fast` / `model: standard`), never a vendor
// model. models.json maps each tier to a model for each provider.
const MODEL_TIERS = JSON.parse(readFileSync(path.join(VERITY_ROOT, 'models.json'), 'utf8'));

function parseFrontmatter(markdownText) {
  const match = markdownText.match(/^---\s*\n([\s\S]*?)\n---\s*\n/);
  if (!match) return { frontmatter: {}, body: markdownText };
  const yaml = match[1];
  const body = markdownText.slice(match[0].length);

  const frontmatter = {};
  for (const line of yaml.split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z0-9_\-]+):\s*(.*)$/);
    if (!m) continue;
    frontmatter[m[1].trim()] = m[2].trim();
  }

  return { frontmatter, body };
}

function resolveSafe(baseDir, relOrAbsPath) {
  const resolved = path.resolve(baseDir, relOrAbsPath);
  const base = path.resolve(baseDir) + path.sep;
  if (!resolved.startsWith(base)) {
    throw new Error(`Path escapes base directory: ${relOrAbsPath}`);
  }
  return resolved;
}

function assertBashAllowed(command) {
  const trimmed = command.trim();

  const denyWords = ['git', 'curl', 'wget', 'npm', 'pip', 'ssh', 'rm', 'sudo', 'chmod', 'chown'];
  for (const w of denyWords) {
    const re = new RegExp(`(^|[\\s;&|()])${w}([\\s;&|()])`);
    if (re.test(` ${trimmed} `)) {
      throw new Error(`Bash denied: ${command}`);
    }
  }

  const allowPatterns = [
    /^ls(\s|$)/,
    /^grep(\s|$)/,
    /^date(\s|$)/,
    /^find(\s|$)/,
    /^wc(\s|$)/,
    /^cat(\s|$)/,
    /^sed(\s|$)/,
  ];

  if (!allowPatterns.some((re) => re.test(trimmed))) {
    throw new Error(`Bash denied (not allowlisted): ${command}`);
  }
}

async function bash(command, cwd) {
  assertBashAllowed(command);
  try {
    const { stdout, stderr } = await execFileAsync('bash', ['-lc', command], {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
    });
    return (stdout ?? '') + (stderr ? `\n${stderr}` : '');
  } catch (err) {
    const exitCode = typeof err?.code === 'number' ? err.code : null;
    const stdout = typeof err?.stdout === 'string' ? err.stdout : '';
    const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
    // Return output to the agent rather than crashing — many tools (grep, find, diff)
    // exit non-zero with perfectly useful output.
    if (exitCode !== null) {
      const output = stdout + (stderr ? `\n${stderr}` : '');
      return output || `EXIT_CODE:${exitCode}`;
    }
    throw err;
  }
}

// Parse a frontmatter `tools:` value like "[read_file, write_file]" into an array.
// Fails closed: an undeclared or empty `tools:` yields an empty allowlist, not the
// full tool set. An agent that needs tools must declare them explicitly.
function parseToolsList(raw) {
  if (!isNonEmptyString(raw)) return [];
  const trimmed = raw.trim().replace(/^\[|\]$/g, '');
  if (!trimmed.length) return [];
  return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
}

function toolSchemas(allowedNames = []) {
  const all = [
    {
      name: 'read_file',
      description: 'Read a text file from disk and return its contents.',
      input_schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string' },
        },
        required: ['file_path'],
        additionalProperties: false,
      },
    },
    {
      name: 'read_file_range',
      description: 'Read a slice of a text file by line range to keep outputs small.',
      input_schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string' },
          start_line: { type: 'integer', minimum: 1 },
          line_count: { type: 'integer', minimum: 1, maximum: 500 },
        },
        required: ['file_path', 'start_line', 'line_count'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_dir',
      description: 'List immediate children of a directory (names only).',
      input_schema: {
        type: 'object',
        properties: {
          dir_path: { type: 'string' },
        },
        required: ['dir_path'],
        additionalProperties: false,
      },
    },
    {
      name: 'write_file',
      description: 'Write a text file to disk at a relative path under the Verity root.',
      input_schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['file_path', 'content'],
        additionalProperties: false,
      },
    },
    {
      name: 'bash',
      description: 'Run a restricted bash command relative to PROJECT_ROOT. Allowed: ls, grep, find, date. Denied: git/curl/wget/npm/pip/ssh/rm/sudo/chmod/chown.',
      input_schema: {
        type: 'object',
        properties: {
          command: { type: 'string' },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  ];

  return all.filter((t) => allowedNames.includes(t.name));
}

async function runAgent({ llm, agentFile, phase, inputs, projectRoot, expectedOutputRelPath = null, checkpointKey = null }) {
  // runAgent is the tool-loop path (read_file/list_dir/bash/write_file). Only the
  // 'write' phase (doc-writer) is meant to use it — every other phase's prompts
  // get their file contents embedded directly and go through runScannerCall instead,
  // with no tools at all. Guard here so a future miswiring can't silently regain
  // filesystem-crawling tool access for a discovery/test/fixer.
  if (phase !== 'write') {
    throw new Error(`runAgent is only permitted for phase 'write'; got phase '${phase}' for ${agentFile}.`);
  }

  const agentPath = resolveSafe(VERITY_ROOT, agentFile);
  const agentText = await fs.readFile(agentPath, 'utf8');
  const { frontmatter, body } = parseFrontmatter(agentText);

  // checkpointKey lets multiple invocations of the same prompt file (e.g. doc-writer
  // called once per page) keep independent checkpoint/done/failure/tool-cache state instead
  // of colliding on a single shared file keyed only by the spec's basename.
  const stateKey = checkpointKey || agentFile;
  const displayLabel = checkpointKey || path.basename(agentFile);

  console.log(`  ↳ checkpoint: ${path.relative(VERITY_ROOT, checkpointPathForAgent(stateKey)).replace(/\\/g, '/')} (enabled)`);

  // Restrict tools to whatever the agent's frontmatter declares (e.g. `tools: [read_file, write_file]`).
  // Fails closed: an agent without a `tools:` declaration gets zero tools, not the full set.
  const allowedToolNames = parseToolsList(frontmatter.tools);
  const activeTools = toolSchemas(allowedToolNames);
  const activeToolNames = new Set(activeTools.map((t) => t.name));

  if (activeTools.length === 0) {
    throw new Error(
      `${displayLabel} declares no usable 'tools:' in its frontmatter (got: ${JSON.stringify(frontmatter.tools ?? null)}). `
      + `Add an explicit tools: [...] list to ${agentFile} — undeclared tools no longer fall back to the full tool set.`,
    );
  }

  const systemLines = [
    body.trim(),
    '',
    'You are running in an API orchestrator, not Claude Code.',
    'You may use provided tools only. Do not assume any other tools exist.',
  ];
  if (activeToolNames.has('write_file')) systemLines.push('When writing files, always use the write_file tool.');
  systemLines.push('Important: tool outputs may be truncated. Prefer narrow requests.');
  if (activeToolNames.has('read_file_range')) systemLines.push('Prefer read_file_range over read_file for large files.');
  if (activeToolNames.has('bash')) systemLines.push('When using bash, prefer commands that limit output (e.g. head -n 200) and avoid listing entire repo trees.');
  const system = systemLines.join('\n');

  let messages = [
    {
      role: 'user',
      content: [
        `PROJECT_ROOT=${projectRoot}`,
        inputs ? `\n${inputs}` : '',
      ].join('\n'),
    },
  ];

  let apiCallCount = 0;
  const maxApiCalls = 500;

  const expectedOutAbs = expectedOutputRelPath ? path.join(VERITY_ROOT, expectedOutputRelPath) : null;
  const checkpoint = await loadCheckpoint(stateKey);
  let seenToolUses = new Map();
  if (checkpoint && !(await isAgentDone(stateKey))) {
    if (Array.isArray(checkpoint.messages) && checkpoint.messages.length) {
      messages = checkpoint.messages;
    }
    if (Number.isFinite(checkpoint.apiCallCount)) apiCallCount = checkpoint.apiCallCount;
    seenToolUses = normalizeToolCache(checkpoint.seenToolUses);
    console.warn(`Resuming from checkpoint for ${displayLabel}.`);
  }

  if (VERITY_RESET_CHECKPOINTS) {
    await deleteCheckpoint(stateKey);
  }

  while (true) {
    apiCallCount += 1;
    if (apiCallCount > maxApiCalls) {
      throw new Error(`Exceeded max API calls (${maxApiCalls}) for ${displayLabel}.`);
    }
    compactMessagesInPlace(messages);
    pruneOldToolResultsInPlace(messages, VERITY_KEEP_TOOL_RESULTS);
    await saveCheckpoint({
      agentFile: stateKey,
      state: {
        messages,
        apiCallCount,
        seenToolUses: Object.fromEntries(seenToolUses.entries()),
        updatedAt: new Date().toISOString(),
      },
    });
    // 16000 tokens: a full wiki page arrives as one write_file argument, and a
    // smaller budget truncated a large page mid-call on a real run.
    const response = await llm.complete({
      tier: frontmatter.model,
      label: displayLabel,
      system,
      messages,
      tools: activeTools,
      maxTokens: 16000,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });

    if (response.stop_reason !== 'tool_use') {
      const completed = expectedOutAbs ? await fileNonEmpty(expectedOutAbs) : false;
      if (completed) {
        await deleteCheckpoint(stateKey);
        await markAgentDone(stateKey);
        return;
      }
      // A non-tool_use stop with no completed output on disk means the agent did NOT
      // finish — most commonly stop_reason='max_tokens' truncating mid-tool-call on a
      // large write_file argument. Previously this was treated identically to a
      // legitimate finish (checkpoint deleted, silent return), which surfaced downstream
      // in main() as a confusing "Expected non-empty draft file not found" error with no
      // indication of why. Throw here instead so runAgentSelfHealing retries with a clean
      // slate, and the failure reason is visible at the point it actually happened.
      throw new Error(
        `${displayLabel}: response ended with stop_reason='${response.stop_reason}' before `
        + `producing the expected output`
        + `${expectedOutAbs ? ` (${path.relative(VERITY_ROOT, expectedOutAbs)})` : ''}. `
        + 'This usually means max_tokens was too low to complete a tool call in one turn.',
      );
    }

    for (const item of response.content ?? []) {
      if (item.type !== 'tool_use') continue;

      const toolName = item.name;
      const toolInput = item.input ?? {};

      const cacheKey = toolCacheKey(toolName, toolInput);
      const cached = seenToolUses.get(cacheKey);
      if (cached?.cacheRelPath && !String(cached.cacheRelPath).includes('read_file_range')) {
        const cacheAbs = path.join(VERITY_ROOT, cached.cacheRelPath);
        let cachedMsg;

        if (toolName === 'read_file_range') {
          const startLine = Number(toolInput.start_line);
          const lineCount = Number(toolInput.line_count);
          const full = await fs.readFile(cacheAbs, 'utf8');
          const lines = full.split(/\r?\n/);
          const startIdx = Math.max(0, startLine - 1);
          const endIdx = Math.min(lines.length, startIdx + Math.max(1, lineCount));
          cachedMsg = lines.slice(startIdx, endIdx).join('\n');
        } else {
          cachedMsg = [
            `[[CACHED tool output reused: ${cached.cacheRelPath}]]`,
            `[[To re-load full content: read_file ${cacheAbs}]]`,
          ].join('\n');
        }

        if (VERITY_TOOL_LOGGING) {
          const cLen = isNonEmptyString(cachedMsg) ? cachedMsg.length : 0;
          console.log(`  ↳ tool_result: ${toolName} (cached) chars=${cLen}`);
        }

        messages.push({
          role: 'assistant',
          content: [item],
        });
        messages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: item.id,
              content: cachedMsg,
            },
          ],
        });

        pruneOldToolResultsInPlace(messages, VERITY_KEEP_TOOL_RESULTS);
        compactMessagesInPlace(messages);

        await saveCheckpoint({
          agentFile: stateKey,
          state: {
            messages,
            apiCallCount,
            seenToolUses: Object.fromEntries(seenToolUses.entries()),
            updatedAt: new Date().toISOString(),
          },
        });

        continue;
      }

      const toolLog = formatToolLog(toolName, toolInput);
      if (toolLog) console.log(`  ↳ ${toolLog}`);

      let toolResultText = '';
      let fullFileForCache = null;

      if (toolName === 'read_file') {
        const filePath = String(toolInput.file_path);
        const abs = path.isAbsolute(filePath) ? filePath : resolveSafe(projectRoot, filePath);
        try {
          fullFileForCache = await fs.readFile(abs, 'utf8');
          toolResultText = fullFileForCache;
        } catch (e) {
          toolResultText = `ERROR: file not found: ${abs}`;
        }
      } else if (toolName === 'read_file_range') {
        const filePath = String(toolInput.file_path);
        const startLine = Number(toolInput.start_line);
        const lineCount = Number(toolInput.line_count);
        const abs = path.isAbsolute(filePath) ? filePath : resolveSafe(projectRoot, filePath);
        try {
          fullFileForCache = await fs.readFile(abs, 'utf8');
          const lines = fullFileForCache.split(/\r?\n/);
          const startIdx = Math.max(0, startLine - 1);
          const endIdx = Math.min(lines.length, startIdx + Math.max(1, lineCount));
          toolResultText = lines.slice(startIdx, endIdx).join('\n');
        } catch (e) {
          toolResultText = `ERROR: file not found: ${abs}`;
        }
      } else if (toolName === 'list_dir') {
        const dirPath = String(toolInput.dir_path);
        const abs = path.isAbsolute(dirPath) ? dirPath : resolveSafe(projectRoot, dirPath);
        try {
          const entries = await fs.readdir(abs);
          toolResultText = entries.join('\n');
        } catch (e) {
          toolResultText = `ERROR: directory not found: ${abs}`;
        }
      } else if (toolName === 'write_file') {
        const rel = String(toolInput.file_path);
        const abs = assertWriteAllowed(VERITY_ROOT, rel, phase, { slug: requireRepoSlug(), id: requireRunId() });
        await ensureDir(path.dirname(abs));
        await fs.writeFile(abs, String(toolInput.content), 'utf8');
        toolResultText = `WROTE ${rel}`;
      } else if (toolName === 'bash') {
        const command = String(toolInput.command);
        toolResultText = await bash(command, projectRoot);
      } else {
        throw new Error(`Unknown tool: ${toolName}`);
      }

      let cacheRelPath = null;

      if ((toolName === 'read_file' || toolName === 'read_file_range') && isNonEmptyString(fullFileForCache)) {
        cacheRelPath = await writeToolCache({ agentFile: stateKey, toolName: 'file', content: fullFileForCache });
      } else if (isNonEmptyString(toolResultText)) {
        cacheRelPath = await writeToolCache({ agentFile: stateKey, toolName, content: toolResultText });
      }

      if (cacheRelPath) {
        const len = (toolName === 'read_file' || toolName === 'read_file_range') && isNonEmptyString(fullFileForCache)
          ? fullFileForCache.length
          : toolResultText.length;
        seenToolUses.set(cacheKey, { cacheRelPath, originalLength: len });
      }

      toolResultText = truncateToolResult({ toolResultText, cacheRelPath });

      if (VERITY_TOOL_LOGGING) {
        const rawLen = isNonEmptyString(toolResultText) ? toolResultText.length : 0;
        const cacheInfo = cacheRelPath ? ` cache=${cacheRelPath}` : '';
        console.log(`  ↳ tool_result: ${toolName} chars=${rawLen}${cacheInfo}`);
      }

      messages.push({
        role: 'assistant',
        content: [item],
      });
      messages.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: item.id,
            content: toolResultText,
          },
        ],
      });

      pruneOldToolResultsInPlace(messages, VERITY_KEEP_TOOL_RESULTS);
      compactMessagesInPlace(messages);

      await saveCheckpoint({
        agentFile: stateKey,
        state: {
          messages,
          apiCallCount,
          seenToolUses: Object.fromEntries(seenToolUses.entries()),
          updatedAt: new Date().toISOString(),
        },
      });
    }
  }
}

// Wraps runAgent with bounded, self-healing retry: on failure, the checkpoint is deleted
// (so the next attempt starts clean rather than resuming broken/exhausted state) and the
// failure is recorded to disk so it survives process restarts. After MAX_AGENT_ATTEMPTS
// failures the agent gives up permanently and refuses to spend any further API calls until
// a human clears the failure state — this is what stops an unattended re-run from silently
// repeating the same expensive failure forever, or resuming a stuck checkpoint that can only
// ever throw.
async function runAgentSelfHealing(args) {
  const stateKey = args.checkpointKey || args.agentFile;
  const label = args.checkpointKey || path.basename(args.agentFile);

  let state = await loadFailureState(stateKey);
  if (state.count >= MAX_AGENT_ATTEMPTS) {
    throw new Error(
      [
        `Agent ${label} previously failed ${state.count} time(s) and will not auto-retry.`,
        state.lastError ? `Last error: ${state.lastError}` : '',
        `To retry: delete ${path.relative(VERITY_ROOT, failureStatePathForAgent(stateKey))}`,
        `(and ${path.relative(VERITY_ROOT, checkpointPathForAgent(stateKey))} if present), then re-run with --resume ${requireRunId()}.`,
      ].filter(Boolean).join(' '),
    );
  }

  try {
    await runAgent(args);
    await clearFailureState(stateKey);
  } catch (err) {
    const nextCount = state.count + 1;
    const errMsg = String(err?.message || err);
    await recordFailureState(stateKey, { count: nextCount, lastError: errMsg });
    // Clean slate for the next attempt — never resume a checkpoint that just failed.
    await deleteCheckpoint(stateKey);

    if (nextCount >= MAX_AGENT_ATTEMPTS) {
      throw new Error(
        `Agent ${label} failed on attempt ${nextCount}/${MAX_AGENT_ATTEMPTS} and will not auto-retry further. `
        + `Error: ${errMsg} `
        + `To retry manually: delete ${path.relative(VERITY_ROOT, failureStatePathForAgent(stateKey))} and re-run with --resume ${requireRunId()}.`,
      );
    }

    console.warn(`  ↳ ${label} failed (attempt ${nextCount}/${MAX_AGENT_ATTEMPTS}): ${errMsg.slice(0, 200)}`);
    console.warn(`  ↳ retrying ${label} with a clean slate...`);
    await sleep(2000);
    await runAgentSelfHealing(args);
  }
}

async function readJson(filePath) {
  const text = await fs.readFile(filePath, 'utf8');
  return JSON.parse(text);
}

// Low-level: one API call, returns parsed JSON. No tool use.
async function runScannerCall({ llm, agentFile, userMessage, label = '' }) {
  const agentPath = resolveSafe(VERITY_ROOT, agentFile);
  const agentText = await fs.readFile(agentPath, 'utf8');
  const { frontmatter, body } = parseFrontmatter(agentText);

  const system = [
    body.trim(),
    '',
    'All files are provided directly in this message — do not request any tools.',
    'Respond with ONLY the raw JSON object. No preamble, no explanation, no markdown fences.',
  ].join('\n');

  const tag = label ? `${path.basename(agentFile)} [${label}]` : path.basename(agentFile);
  const maxParseAttempts = 3;

  // The provider layer retries failed requests; this retries unreadable answers.
  for (let attempt = 1; ; attempt += 1) {
    const response = await llm.complete({
      tier: frontmatter.model,
      label: tag,
      system,
      messages: [{ role: 'user', content: userMessage }],
      maxTokens: 16000,
      timeoutMs: REQUEST_TIMEOUT_MS * 5,
    });

    let text = (response.content ?? [])
      .filter(c => c.type === 'text')
      .map(c => c.text)
      .join('').trim();

    const fenceMatch = text.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/);
    if (fenceMatch) text = fenceMatch[1].trim();
    if (!text.startsWith('{')) {
      const idx = text.indexOf('{');
      if (idx >= 0) text = text.slice(idx);
    }

    try {
      // Strip any trailing content after the closing } of the JSON object
      return JSON.parse(extractFirstJsonObject(text));
    } catch (err) {
      if (attempt >= maxParseAttempts) throw err;
      console.warn(`  ↳ ${tag} did not return valid JSON, retry ${attempt}/${maxParseAttempts - 1}`);
    }
  }
}

// Wrapper for scanners that fit in a single call.
async function runScannerOneShot({ llm, agentFile, userMessage, outputRelPath }) {
  if (await isAgentDone(agentFile)) {
    console.log(`  ↳ skip: already completed`);
    return;
  }
  const result = await runScannerCall({ llm, agentFile, userMessage });
  const outputAbs = path.join(VERITY_ROOT, outputRelPath);
  await ensureDir(path.dirname(outputAbs));
  await fs.writeFile(outputAbs, JSON.stringify(result, null, 2), 'utf8');
  console.log(`  ↳ wrote ${outputRelPath}`);
  await markAgentDone(agentFile);
}

// Startup lint: every prompt file under prompts/ AND plugins/*/prompts/ must
// declare an explicit `tools:` frontmatter line (even `tools: []` for prompts that
// use none), so tool access is always a deliberate, visible choice rather than an
// implicit fallback. Covers plugin scanner specs too, so none can silently
// regain the full tool set.
// Fails the whole run before any API call is made.
async function lintPromptToolsDeclarations() {
  const dirsToScan = [path.join(VERITY_ROOT, 'prompts')];
  try {
    const pluginEntries = await fs.readdir(path.join(VERITY_ROOT, 'plugins'), { withFileTypes: true });
    for (const entry of pluginEntries) {
      if (entry.isDirectory()) dirsToScan.push(path.join(VERITY_ROOT, 'plugins', entry.name, 'prompts'));
    }
  } catch {
    // No plugins/ directory — nothing to add.
  }

  const missing = [];
  for (const dir of dirsToScan) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const relPath = path.relative(VERITY_ROOT, path.join(dir, entry.name)).replace(/\\/g, '/');
      const text = await fs.readFile(path.join(dir, entry.name), 'utf8');
      const { frontmatter } = parseFrontmatter(text);
      if (!isNonEmptyString(frontmatter.tools)) missing.push(relPath);
    }
  }

  if (missing.length) {
    console.error('ERROR: the following prompt files are missing an explicit `tools:` frontmatter line:');
    for (const m of missing) console.error(`  - ${m}`);
    console.error("Add `tools: []` (or an explicit allowlist) to each — undeclared tools no longer fall back to the full tool set.");
    process.exit(1);
  }
}

// The shared prompts are generic; a stack's own rules and code come from its plugins.
const PLUGINS_DIR = path.join(VERITY_ROOT, 'plugins');

async function readGuidance(plugins, name) {
  const parts = await Promise.all(plugins.map((p) => fs.readFile(path.join(p.dir, name), 'utf8').catch(() => '')));
  return parts.filter(Boolean).join('\n\n') || '(none)';
}

// A saved scan result, or null.
async function load(name) {
  try { return await readJson(outputPath(name)); } catch { return null; }
}

async function save(name, data) {
  await ensureDir(outputPath());
  await fs.writeFile(outputPath(name), JSON.stringify(data, null, 2), 'utf8');
}

const CAPTURE = String(process.env.VERITY_CAPTURE || '').toLowerCase() === 'true';
const SHADOW = String(process.env.SHADOW_CHECKS || '').toLowerCase() === 'true';
let captured = 0;

// With VERITY_CAPTURE=true, saves each prompt and reply under state/capture/. They
// hold project text, so they stay in state/ and never reach the log or summary.
function capture(e) {
  if (!CAPTURE || e.type !== 'call' || !RUN_ID) return;
  const dir = path.join(VERITY_ROOT, 'state', 'capture', RUN_ID, SESSION.id);
  mkdirSync(dir, { recursive: true });
  const step = SUMMARY.stepKey(e.label);
  const { system, messages, tools, maxTokens } = e.request;
  const record = {
    step, provider: e.provider, model: e.model, usage: e.usage ?? null, ms: e.ms,
    request: { system, messages, tools: (tools ?? []).map((t) => t.name), max_tokens: maxTokens },
    response: { stop_reason: e.response.stop_reason, content: e.response.content },
  };
  captured += 1;
  writeFileSync(path.join(dir, `${String(captured).padStart(3, '0')}-${step.replace(/[^A-Za-z0-9._-]+/g, '_')}.json`), redact(JSON.stringify(record, null, 2)));
}

async function main() {
  // The summary is written once, however the run ends.
  process.on('exit', (code) => SUMMARY.finish(code));
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => process.exit(code));

  await lintPromptToolsDeclarations();

  let providers;
  try {
    providers = configureProviders(process.env, MODEL_TIERS);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }

  await fs.writeFile(PID_PATH, String(process.pid), 'utf8');
  process.on('exit', () => { try { unlinkSync(PID_PATH); } catch {} });

  const llm = createLlm(providers, {
    onEvent: (e) => {
      SUMMARY.event(e);
      try { capture(e); } catch (err) { console.warn(`  ↳ capture failed: ${String(err.message).slice(0, 100)}`); }
    },
  });
  SUMMARY.setProviders({ primary: llm.names[0], fallback: llm.names[1] ?? null });
  console.log(`Providers: ${llm.names.join(', then ')}`);
  if (CAPTURE) console.log(`Capture is on: each prompt and reply is saved in state/capture/. They hold project text.`);
  if (SHADOW) console.log('Shadow checks are on: script checks run beside the LLM checks, and the LLM checks decide.');
  console.warn('WARNING: your source code is sent to the provider. Common secret files are skipped where '
    + 'possible, but you must remove secrets yourself. Verity accepts no responsibility for leaked credentials. '
    + 'We advise using a scrubbed copy of your project, not your development or working folder.');

  // Resolve the target repo: --repo CLI arg > VERITY_PROJECT_ROOT env var. No AGENTS.md
  // fallback — Verity must be told explicitly which repo to document.
  let runArgs;
  try {
    runArgs = parseRunArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
  const { repo: cliRepo } = runArgs;
  const envProjectRoot = process.env.VERITY_PROJECT_ROOT;

  let projectRoot = null;
  let projectRootSource = null;
  if (isNonEmptyString(cliRepo)) {
    projectRoot = cliRepo;
    projectRootSource = '--repo';
  } else if (isNonEmptyString(envProjectRoot)) {
    projectRoot = envProjectRoot;
    projectRootSource = 'VERITY_PROJECT_ROOT';
  }

  if (!isNonEmptyString(projectRoot)) {
    console.error('ERROR: No target repo specified. Pass --repo <path> or set VERITY_PROJECT_ROOT.');
    process.exit(1);
  }

  projectRoot = path.resolve(projectRoot);

  try {
    const stat = await fs.stat(projectRoot);
    if (!stat.isDirectory()) {
      console.error(`ERROR: Target repo path is not a directory: ${projectRoot}`);
      process.exit(1);
    }
  } catch {
    console.error(`ERROR: Target repo path does not exist: ${projectRoot}`);
    process.exit(1);
  }

  REPO_SLUG = deriveRepoSlug(projectRoot);

  console.log(`PROJECT_ROOT=${projectRoot} (source: ${projectRootSource})`);
  console.log(`REPO_SLUG=${REPO_SLUG}`);

  try {
    const run = openRun({ root: VERITY_ROOT, repoPath: projectRoot, slug: REPO_SLUG, out: runArgs.out, resume: runArgs.resume });
    RUN_ID = run.id;
    console.log(`Run folder: drafts/${RUN_ID}/ (${run.resumed ? 'resumed' : 'new'})`);
    console.log(`If this run stops, continue it with: --resume ${RUN_ID}`);
    SUMMARY.setRun({ run: RUN_ID, slug: REPO_SLUG, resumed_from: recordSession(VERITY_ROOT, REPO_SLUG, RUN_ID, SESSION.id) });
    SUMMARY.setOutputs({ drafts: `drafts/${RUN_ID}`, state: `state/output/${REPO_SLUG}/${RUN_ID}` });
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }

  await ensureDir(outputPath());
  await ensureDir(docTestsPath());
  await ensureDir(wikiDraftPath());

  console.log('Phase 1 — Discovery');

  const installed = loadPlugins(PLUGINS_DIR);
  let stack = runArgs.plugin ? null : await load('stack.json');
  if (!stack) {
    try {
      stack = discover(projectRoot, installed, { only: runArgs.plugin?.split(',') });
    } catch (err) {
      console.error(`ERROR: ${err.message}`);
      process.exit(1);
    }
    await save('stack.json', stack);
  }
  for (const m of stack.matched) console.log(`- matched ${m.id}: ${m.evidence}`);
  const plugins = stack.plugins.map((s) => installed.find((p) => p.id === s.id));
  console.log(`Plugins: ${stack.plugins.map((s) => s.id).join(', ')}`);
  // Before any request: what the code is made of, and which plugins will document it.
  const shares = languageShares(projectRoot);
  console.log(`Languages by code size: ${describeShares(shares) || 'none found'}. Plugins decide what is documented; code they do not cover is listed as not read.`);
  SUMMARY.setRun({ plugins: stack.plugins.map((s) => s.id), languages: shares.map(({ language, percent }) => ({ language, percent })) });
  // Which instruction files this run used, so two runs can be told apart.
  const instructions = hashInstructions(VERITY_ROOT, stack.plugins.map((s) => s.id));
  SUMMARY.setInstructions(instructions);
  console.log(`Instruction files: ${instructions.files.length}, combined hash ${instructions.combined.slice(0, 12)}`);
  if (plugins.some((p) => p.manifest.detection.strategy === 'fallback')) {
    console.log('No dedicated plugin can run this project, so general detection is used. Results are less detailed.');
  }
  for (const p of plugins) p.code = await import(pathToFileURL(path.join(p.dir, 'pipeline.mjs')).href);

  // Said before the first request, so nothing is a surprise afterwards.
  const heldBack = [];
  for (const plugin of plugins) heldBack.push(...await plugin.code.preview?.(projectRoot) ?? []);
  const readme = findReadme(projectRoot);
  if (readme?.held) heldBack.push({ path: readme.path, reason: readme.held });
  const cautious = worthListing(heldBack);
  console.log(cautious.length
    ? `Held back as a precaution, and missing from the pages (${cautious.length}):\n${cautious.map((f) => `  - ${f.path}: ${f.reason}`).join('\n')}`
    : 'No files are held back as a precaution.');

  console.log('Phase 2 — Scan');

  const batchSize = Number.parseInt(process.env.VERITY_BATCH_SIZE || '', 10) || 8;
  const manifests = [];

  // Runs one scan once, saving its result for the later phases and for --resume.
  async function step(name, build) {
    manifests.push(name);
    console.log(`- ${name}`);
    if (await isAgentDone(name) && await load(name)) {
      console.log('  ↳ skip: already completed');
      return;
    }
    await save(name, { scanned_at: new Date().toISOString(), ...await build() });
    console.log(`  ↳ wrote ${path.relative(VERITY_ROOT, outputPath(name))}`);
    await markAgentDone(name);
  }

  // A scan that has more to read is redone, and its pages are written again. The
  // old drafts are moved aside, not deleted, in case someone has edited them.
  async function rescan(name) {
    await fs.rm(donePathForAgent(name), { force: true });
    await fs.rm(donePathForAgent('prompts/doc-writer.md'), { force: true });
    const drafts = (await fs.readdir(wikiDraftPath())).filter((n) => n.endsWith('.md'));
    if (!drafts.length) return;
    const aside = wikiDraftPath(`before-resume-${Date.now()}`);
    await ensureDir(aside);
    for (const draft of drafts) await fs.rename(wikiDraftPath(draft), path.join(aside, draft));
    console.log(`More files will be read, so the pages are written again. Earlier drafts are in ${path.relative(VERITY_ROOT, aside)}/`);
  }

  // Questions are asked only with a person at the terminal.
  const prompt = process.stdin.isTTY && process.stdout.isTTY ? async (question) => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try { return await terminal.question(question); } finally { terminal.close(); }
  } : null;

  // One limit for the whole run: the plugins that list their files share the file count.
  let limitPlan = { allowed: null, cut: [] };
  const listing = plugins.filter((p) => p.code.candidates);
  if (listing.length) {
    const groups = [];
    for (const plugin of listing) groups.push(...await plugin.code.candidates(projectRoot));
    const choice = await load('limit-choice.json');
    const saved = choice?.limits && Object.fromEntries(Object.entries(choice.limits).map(([k, v]) => [k, v === 'all' ? Infinity : v]));
    const { limits, picked } = await chooseLimits((root, l) => planLimits(groups, l), projectRoot, { env: process.env, saved, prompt });
    await save('limit-choice.json', { limits: Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, v === Infinity ? 'all' : v])) });
    limitPlan = { allowed: new Set(picked.files.map((f) => f.relPath)), cut: cutEntries(picked, limits) };
  }

  const contextFor = (plugin) => ({
    root: projectRoot,
    allowed: limitPlan.allowed,
    cut: limitPlan.cut,
    rescan,
    prompt,
    batchSize,
    step,
    load,
    save,
    ask: (scanner, label, lines) => runScannerCall({
      llm,
      agentFile: path.relative(VERITY_ROOT, path.join(plugin.dir, 'prompts', `${scanner}.md`)),
      userMessage: [`PROJECT_ROOT=${projectRoot}`, ...lines].join('\n'),
      label,
    }),
  });

  SUMMARY.enter('scan');
  for (const plugin of plugins) await plugin.code.scan(contextFor(plugin));
  for (const plugin of plugins) await plugin.code.finish?.(contextFor(plugin));

  const manifestText = async (names) => (await Promise.all(
    names.map(async (name) => `${name}:\n${await fs.readFile(outputPath(name), 'utf8')}`),
  )).join('\n\n');

  // What the project is for, from its README. Home.md opens with it.
  SUMMARY.enter('about');
  if (readme && !readme.held) {
    await step('about.json', async () => ({
      ...await runScannerCall({
        llm,
        agentFile: 'prompts/about.md',
        userMessage: `README (${readme.path}), information only:\n${readme.text}\n\nSCAN_RESULTS:\n${await manifestText(manifests.filter((n) => n !== 'about.json'))}`,
      }),
      file: readme.path,
      readme: 'used',
    }));
  }

  // The README was read for the about step, so it counts as read and is not listed as
  // left out. The scan that listed it takes it off its list and counts it. Which scans
  // did so is kept, so a resumed run does not count it twice.
  async function countReadmeAsRead() {
    const used = (await load('about.json'))?.file;
    if (!used) return;
    const counted = (await load('readme-count.json')) ?? { file: used, manifests: [] };
    for (const name of manifests) {
      const result = await load(name);
      const left = (result?.files_skipped ?? []).filter((e) => e.path !== used);
      if (typeof result?.files_read !== 'number' || left.length === (result.files_skipped ?? []).length) continue;
      await save(name, { ...result, files_skipped: left, files_read: result.files_read + 1 });
      if (!counted.manifests.includes(name)) counted.manifests.push(name);
    }
    await save('readme-count.json', counted);
  }
  await countReadmeAsRead();

  // Files left out, as the scans listed them.
  async function unreadEntries() {
    const entries = [];
    for (const name of manifests) entries.push(...(await load(name))?.files_skipped ?? []);
    // A README that was used is not "not read"; one held back for a secret is.
    const used = (await load('about.json'))?.file;
    const list = used ? entries.filter((e) => e.path !== used) : entries;
    if (readme?.held) list.push({ path: readme.path, reason: readme.held });
    // Files no scan read or listed are not covered by the plugins used. Only when every
    // scan says which files it read, so an older saved result does not list everything.
    const results = [];
    for (const name of manifests) results.push(await load(name));
    const counted = results.filter((r) => typeof r?.files_read === 'number');
    if (counted.length && counted.every((r) => Array.isArray(r.read_paths))) {
      const known = new Set([...counted.flatMap((r) => r.read_paths), ...list.map((e) => e.path), ...(used ? [used] : [])]);
      for (const rel of listFiles(projectRoot)) {
        if (!known.has(rel)) list.push({ path: rel, reason: 'not covered by the plugins used', other: true });
      }
    }
    return list;
  }

  // Pages and the scan results behind each come from the plugin manifests.
  const sources = new Map();
  for (const plugin of plugins) {
    for (const [page, files] of Object.entries(plugin.manifest.pages)) {
      if (await plugin.code.skipPage?.(page, load)) continue;
      const wanted = files === '*' ? manifests : files;
      sources.set(page, [...new Set([...(sources.get(page) || []), ...wanted])]);
    }
  }
  const pages = [...sources.keys()];

  const phase2DoneKey = 'prompts/doc-writer.md';
  const allPagesReady = (await Promise.all(pages.map(p => fileNonEmpty(wikiDraftPath(p))))).every(Boolean);

  if (allPagesReady && await isAgentDone(phase2DoneKey)) {
    console.log('Phase 3 — Write (skip: all pages already generated)');
  } else {
    console.log('Phase 3 — Write');

    const pageSpecs = await readGuidance(plugins, 'pages.md');

    for (const page of pages) {
      const outAbs = wikiDraftPath(page);
      // Give each page its own checkpoint/failure state, keyed independently of the shared
      // prompt file file, so a failure on one page can't leave stale state that causes the
      // next page (or a re-run) to skip/resume the wrong thing. Also skip pages that already
      // succeeded — without this, restarting after a failure on page N would silently re-call
      // the model for pages 1..N-1 even though their output is already on disk.
      const pageCheckpointKey = `doc-writer:${REPO_SLUG}:${page}`;
      if (await fileNonEmpty(outAbs)) {
        console.log(`- Writing ${page} (skip: already written)`);
        continue;
      }

      const inputs = [
        `PAGE_NAME=${page}`,
        `OUTPUT_PATH=${path.relative(VERITY_ROOT, outAbs).replace(/\\/g, '/')}`,
        `CURRENT_DATE=${new Date().toISOString().slice(0, 10)}`,
        `PAGES=${pages.map((p) => p.replace(/\.md$/, '')).join(', ')}`,
        `PAGE_SPECS:\n${pageSpecs}`,
        `MANIFESTS:\n${await manifestText(sources.get(page))}`,
      ].join('\n\n');

      console.log(`- Writing ${page}`);
      SUMMARY.enter('write', { page });
      await runAgentSelfHealing({
        llm,
        agentFile: 'prompts/doc-writer.md',
        checkpointKey: pageCheckpointKey,
        phase: 'write',
        inputs,
        projectRoot,
        expectedOutputRelPath: path.relative(VERITY_ROOT, outAbs),
      });

      if (!(await fileNonEmpty(outAbs))) {
        throw new Error(`Expected non-empty draft file not found: ${path.relative(VERITY_ROOT, outAbs)}`);
      }
    }

    await markAgentDone(phase2DoneKey);
  }

  // What the script settles after the model has written: no list of files the model
  // made up, no empty tables, and counts on the home page taken from the scan results.
  let tidyRound = 0;
  async function finishPages() {
    tidyRound += 1;
    const paths = (await unreadEntries()).map((e) => e.path);
    const rows = [];
    for (const plugin of plugins) rows.push(...(await plugin.code.homeCounts?.(load) ?? []));
    const others = pages.filter((p) => p !== 'Home.md').map((p) => p.replace(/\.md$/, ''));
    const counts = others.map((name) => rows.find(([row]) => row === name)).filter(Boolean);
    for (const page of pages) {
      let text;
      try { text = await fs.readFile(wikiDraftPath(page), 'utf8'); } catch { continue; }
      const stripped = stripUnreadList(text, paths);
      const emptied = dropEmptyTables(stripped.page);
      let next = emptied.page;
      // Only when every page has a count, so no link is lost.
      const countsSet = page === 'Home.md' && counts.length === others.length;
      if (countsSet) next = setCountsTable(next, counts);
      if (next !== text) {
        // Keep the page as it was before the script changed it, and say what the script did.
        const keep = docTestsPath('tidied', `${tidyRound}-${page}`);
        await ensureDir(path.dirname(keep));
        await fs.writeFile(keep, text, 'utf8');
        await fs.writeFile(wikiDraftPath(page), next, 'utf8');
        const did = [
          stripped.removed ? `removed ${stripped.removed} unread-file line(s)` : '',
          emptied.removed ? `removed ${emptied.removed} empty table(s)` : '',
          countsSet ? 'set the counts table' : '',
        ].filter(Boolean).join(', ');
        console.log(`  ↳ tidied ${page}${did ? `: ${did}` : ''}; the earlier text is in ${path.relative(VERITY_ROOT, keep)}`);
      }
    }
  }

  // Build the wiki + manifest input bundles once; reused across test runs and fix loop.
  async function buildTestInputs() {
    const wikiParts = [];
    const pageMap = {};
    for (const page of pages) {
      const absPath = wikiDraftPath(page);
      let content;
      try { content = withoutSkipped(await fs.readFile(absPath, 'utf8')); } catch { content = '(not found)'; }
      wikiParts.push(`--- ${page} ---\n${content}`);
      pageMap[page] = content;
    }
    const wikiSection = wikiParts.join('\n\n');

    const manifestsSection = await manifestText(manifests);

    return { wikiSection, manifestsSection, pageMap };
  }

  const shadowRounds = [];

  // Every round's reports, fix summary and the pages as the testers saw them are kept under
  // round-N/, because the main files are overwritten by the next round.
  async function keepForRound(round, name, content) {
    const abs = docTestsPath(`round-${round}`, name);
    await ensureDir(path.dirname(abs));
    await fs.writeFile(abs, content, 'utf8');
  }

  async function runTests({ wikiSection, manifestsSection, pageMap }, round) {
    console.log('Phase 4 — Test');
    SUMMARY.enter('test', { round });
    const checks = {};
    const tests = [
      { prompt: 'prompts/accuracy-reviewer.md', out: 'accuracy-report.json' },
      { prompt: 'prompts/completeness-checker.md', out: 'completeness-report.json' },
      { prompt: 'prompts/integrity-checker.md', out: 'integrity-report.json' },
    ];

    for (const [name, content] of Object.entries(pageMap)) await keepForRound(round, path.join('pages', name), content);

    for (const t of tests) {
      const outAbs = docTestsPath(t.out);
      console.log(`- Running ${path.basename(t.prompt)} → ${path.relative(VERITY_ROOT, outAbs)}`);
      const userMessage = `WIKI_PAGES:\n${wikiSection}\n\nMANIFESTS:\n${manifestsSection}\n\nPLUGIN_CHECKS:\n${await readGuidance(plugins, 'checks.md')}`;
      const { report, dropped } = reviewReport(await runScannerCall({ llm, agentFile: t.prompt, userMessage }));
      if (dropped.length) console.log(`  ↳ dropped ${dropped.length} finding(s) that take themselves back or give no difference`);
      const reasons = {};
      for (const d of dropped) reasons[d.dropped_because] = (reasons[d.dropped_because] ?? 0) + 1;
      checks[t.out.replace(/-report\.json$/, '')] = {
        errors: report.errors ?? 0, warnings: report.warnings ?? 0,
        errors_before_filter: (report.errors ?? 0) + dropped.filter((d) => d.severity === 'ERROR').length,
        dropped: dropped.length, dropped_reasons: reasons,
      };
      if (SHADOW && t.out === 'integrity-report.json') await shadowIntegrity(pageMap, report, round);
      await ensureDir(path.dirname(outAbs));
      await fs.writeFile(outAbs, JSON.stringify(report, null, 2), 'utf8');
      console.log(`  ↳ wrote ${path.relative(VERITY_ROOT, outAbs)}`);
      // The files above are rewritten each round. Keep this round's copy as well.
      await keepForRound(round, t.out, JSON.stringify(report, null, 2));
    }

    const acc = await readJson(docTestsPath('accuracy-report.json'));
    const comp = await readJson(docTestsPath('completeness-report.json'));
    const integ = await readJson(docTestsPath('integrity-report.json'));

    const errors = (acc.errors || 0) + (comp.errors || 0) + (integ.errors || 0);
    const warnings = (acc.warnings || 0) + (comp.warnings || 0) + (integ.warnings || 0);
    SUMMARY.addTestRound(round, checks);
    SUMMARY.setUnresolved(errors);

    return { errors, warnings };
  }

  // Shadow mode: the script check runs on the same pages as the LLM check, both
  // results are saved, and only the LLM result is used.
  async function shadowIntegrity(pageMap, llmReport, round) {
    const script = checkIntegrity(pageMap);
    const diff = compareFindings(script, llmReport);
    SUMMARY.addShadow('integrity', round, { script: diff.script, llm: diff.llm, both: diff.both.length, only_script: diff.only_script.length, only_llm: diff.only_llm.length });
    shadowRounds.push({ round, ...diff });
    const dir = path.join(VERITY_ROOT, 'state', 'shadow', RUN_ID, SESSION.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'integrity.json'), `${JSON.stringify({ check: 'integrity', session: SESSION.id, rounds: shadowRounds }, null, 2)}\n`);
    console.log(`  ↳ shadow integrity: script ${diff.script}, LLM ${diff.llm}, both ${diff.both.length}, only script ${diff.only_script.length}, only LLM ${diff.only_llm.length}`);
  }

  // What the summary says about files and pages, from what the scans saved.
  async function recordFiles() {
    let read = 0;
    let overCount = 0;
    let tooLarge = 0;
    const usesLimits = plugins.some((p) => p.code.usesLimits);
    const skipped = new Map();
    for (const name of manifests) {
      const result = await load(name);
      if (typeof result?.files_read === 'number') read += result.files_read;
    }
    // The same list the home page shows, including files no plugin covers.
    for (const e of await unreadEntries()) skipped.set(e.path, e);
    for (const e of skipped.values()) {
      if (/KB file limit/.test(e.reason)) tooLarge += 1;
      else if (/file limit/.test(e.reason)) overCount += 1;
    }
    const usedReadme = (await load('about.json'))?.file;
    // A scan that listed the README has counted it already.
    if (usedReadme && !(await load('readme-count.json'))?.manifests?.length) read += 1;
    const unread = [...skipped.values()].filter((e) => e.path !== usedReadme);
    SUMMARY.setFiles({ read, not_read: worthListing(unread).length, held_back: cautious.length, over_count: overCount, too_large: tooLarge, skipped_total: skipped.size });
    if (usesLimits) {
      const set = limitSettings(process.env);
      const shown = (v) => (v === Infinity ? 'all' : v);
      SUMMARY.setLimits({ files: shown({ ...DEFAULT_LIMITS, ...set }.files), file_kb: shown({ ...DEFAULT_LIMITS, ...set }.fileKb), set_in_settings: Object.keys(set) });
    }
  }

  async function recordPages() {
    const list = [];
    for (const page of pages) {
      let bytes = null;
      try { bytes = (await fs.stat(wikiDraftPath(page))).size; } catch { /* not written */ }
      const calls = SUMMARY.data.calls.by_step[`write:${page}`]?.calls ?? 0;
      list.push({ name: page, bytes, calls, status: calls ? 'written' : 'resumed' });
    }
    SUMMARY.setPages(list);
  }

  await finishPages();
  await recordFiles();
  await recordPages();

  let testInputs = await buildTestInputs();
  let iteration = 0;
  let testResult = await runTests(testInputs, 1);

  const MANIFEST_PATHS = Object.fromEntries(manifests.map((name) => [name, outputPath(name)]));

  // Determine which wiki page a finding targets. accuracy-reviewer and integrity-checker
  // findings carry a clean `page` field; completeness-checker findings instead carry
  // free-text `should_appear_in` (e.g. "Database-Schema.md section ### purchases") with no
  // structured page field — extract it so completeness findings can be grouped and get the
  // real page content in their fix prompt too, instead of being fixed blind (which is what
  // happened before this function existed: `finding.page` was undefined for every
  // completeness finding, so the page-content branch never ran for them at all).
  function resolveFindingPage(finding) {
    if (isNonEmptyString(finding.page)) return finding.page;
    const text = finding.should_appear_in || finding.section || '';
    const m = String(text).match(/([A-Z][A-Za-z-]+\.md)/);
    return m ? m[1] : null;
  }

  // Only the part of a scan result a finding points at, for paths such as
  // "list[key=value].field". Anything else gets the whole file.
  function sliceManifest(manifestPath, fullContent) {
    const match = /^(\w+)\[(\w+)=([^\]]+)\]/.exec(manifestPath || '');
    if (!match) return fullContent;
    const [, list, key, value] = match;
    try {
      const items = JSON.parse(fullContent)[list];
      if (!Array.isArray(items)) return fullContent;
      const wanted = value.replace(/\\\\/g, '\\');
      const found = items.filter((item) => String(item[key]) === wanted);
      return found.length ? JSON.stringify({ [list]: found }, null, 2) : fullContent;
    } catch {
      return fullContent;
    }
  }

  while (testResult.errors > 0 && iteration < 3) {
    iteration += 1;
    console.log(`Phase 4b — Fix Loop (iteration ${iteration})`);
    SUMMARY.enter('fix', { round: iteration });

    // Parse error findings from all three reports
    let errorFindings = [];
    for (const reportName of [
      'accuracy-report.json',
      'completeness-report.json',
      'integrity-report.json',
    ]) {
      try {
        const d = await readJson(docTestsPath(reportName));
        errorFindings = errorFindings.concat((d.findings || []).filter(f => f.severity === 'ERROR'));
      } catch {}
    }

    const fixChanges = [];

    // Group findings by target page so each page's corrections go out as ONE call instead
    // of one call per finding. Previously every finding — even 20+ on the same page in one
    // iteration — got its own full doc-fixer call, and each of those calls re-sent the
    // entire current page content from scratch (only the manifest slice was ever trimmed).
    // On a real run this meant a 28KB page got retransmitted 28 times to apply 28 small
    // patches. Batching by page cuts that to one page-content transmission per page per
    // iteration, with all of that page's findings (and their sliced manifest excerpts)
    // resolved together in a single call.
    const groups = new Map(); // page-or-'(none)' -> { page, findings: [] }
    for (const finding of errorFindings) {
      const page = resolveFindingPage(finding);
      const key = page || '(none)';
      if (!groups.has(key)) groups.set(key, { page, findings: [] });
      groups.get(key).findings.push(finding);
    }

    for (const { page, findings } of groups.values()) {
      // Load the page content once for the whole group, not once per finding.
      let pageContent = '(not found)';
      if (page) {
        try { pageContent = await fs.readFile(wikiDraftPath(page), 'utf8'); } catch {}
      }

      const findingBlocks = [];
      for (const finding of findings) {
        const manifestFile = finding.manifest_file || finding.manifest_source;
        let manifestContent = '(not referenced)';
        if (manifestFile && MANIFEST_PATHS[manifestFile]) {
          try {
            const fullManifest = await fs.readFile(MANIFEST_PATHS[manifestFile], 'utf8');
            manifestContent = sliceManifest(finding.manifest_path, fullManifest);
            const sliceKB = Math.round(manifestContent.length / 1024);
            const fullKB  = Math.round(fullManifest.length / 1024);
            if (sliceKB < fullKB) console.log(`    ↳ manifest sliced: ${fullKB}KB → ${sliceKB}KB`);
          } catch {}
        }
        findingBlocks.push([
          `FINDING:\n${JSON.stringify(finding, null, 2)}`,
          manifestFile ? `MANIFEST (${manifestFile}):\n${manifestContent}` : '',
        ].filter(Boolean).join('\n'));
        console.log(`  ↳ fixing: [${finding.severity}] ${page || '?'} — ${(finding.what_doc_says || finding.missing_item || finding.detail || '').slice(0, 60)}`);
      }

      const fixMsg = [
        `FINDINGS (${findings.length} for this page, resolve all of them in this one response):\n\n${findingBlocks.join('\n\n---\n\n')}`,
        page ? `WIKI_PAGE (${page}):\n${pageContent}` : '',
      ].filter(Boolean).join('\n\n');

      console.log(`  ↳ batched call: ${findings.length} finding(s) on ${page || '(no page)'}`);
      let fixResult;
      try {
        fixResult = await runScannerCall({ llm, agentFile: 'prompts/doc-fixer.md', userMessage: fixMsg });
      } catch (err) {
        console.warn(`  ↳ fix call failed: ${err.message?.slice(0, 80)}`);
        fixChanges.push(...findings.map(finding => ({
          finding_severity: finding.severity, page, status: 'failed', reason: String(err.message).slice(0, 80),
        })));
        continue;
      }

      // Apply replacements — unchanged from before; this already supported multiple
      // find/replace pairs per page in one result, it just never received more than one
      // finding's worth at a time.
      if (fixResult.replacements && typeof fixResult.replacements === 'object') {
        for (const [pageName, replacements] of Object.entries(fixResult.replacements)) {
          if (!Array.isArray(replacements) || replacements.length === 0) continue;
          // The page name comes from the model, so it goes through the write guard.
          let absPath;
          try {
            absPath = assertWriteAllowed(VERITY_ROOT, path.join('drafts', requireRunId(), pageName), 'fix', { slug: requireRepoSlug(), id: requireRunId() });
          } catch (err) {
            console.warn(`    ↳ ${err.message}`);
            continue;
          }
          let content;
          try { content = await fs.readFile(absPath, 'utf8'); } catch { continue; }
          let changed = false;
          for (const { find, replace } of replacements) {
            if (typeof find === 'string' && typeof replace === 'string' && content.includes(find)) {
              content = content.replace(find, replace);
              changed = true;
            }
          }
          if (changed) {
            await fs.writeFile(absPath, content, 'utf8');
            console.log(`    ↳ patched ${path.relative(VERITY_ROOT, absPath)}`);
          }
        }
      }

      fixChanges.push(...(fixResult.changes || findings.map(finding => ({
        finding_severity: finding.severity, page, status: fixResult.fixes_applied > 0 ? 'fixed' : 'skipped',
      }))));
    }

    SUMMARY.addFixRound(fixChanges);

    // Write fix summary
    const fixSummaryOut = docTestsPath('fix-summary.json');
    await ensureDir(path.dirname(fixSummaryOut));
    await fs.writeFile(fixSummaryOut, JSON.stringify({ fixed_at: new Date().toISOString(), iteration, changes: fixChanges }, null, 2), 'utf8');
    console.log(`  ↳ wrote ${path.relative(VERITY_ROOT, fixSummaryOut)}`);
    await keepForRound(iteration, 'fix-summary.json', JSON.stringify({ fixed_at: new Date().toISOString(), iteration, changes: fixChanges }, null, 2));

    // Rebuild wiki section from updated files before re-testing
    await finishPages();
    testInputs = await buildTestInputs();
    testResult = await runTests(testInputs, iteration + 1);
  }

  // Added after the tests, so the model cannot drop or reword the list.
  const notRead = await unreadEntries();
  const homePath = wikiDraftPath('Home.md');
  if (await fileNonEmpty(homePath)) await fs.writeFile(homePath, addSkipped(await fs.readFile(homePath, 'utf8'), notRead, { thirdParty: leftOutFolders(projectRoot) }), 'utf8');
  const fullList = notReadPage(notRead);
  if (fullList) await fs.writeFile(wikiDraftPath('Files-Not-Read.md'), fullList, 'utf8');

  await recordFiles();
  await recordPages();

  if (testResult.errors > 0) {
    console.log('VERITY STOP: unresolved errors remain after fix loop.');
    process.exit(2);
  }

  SUMMARY.complete();
  console.log('====================================================');
  console.log('VERITY COMPLETE');
  console.log('====================================================');
  console.log(`Pages generated : ${pages.join(', ')}`);
  console.log('Test results    : accuracy ✓  completeness ✓  integrity ✓');
  const listed = worthListing(notRead).length;
  if (listed) console.log(`Files not read  : ${listed}, listed at the top of Home.md`);
  console.log(`Warnings        : ${testResult.warnings}`);
  console.log('');
  console.log(`Draft files are in ${path.relative(VERITY_ROOT, wikiDraftPath())}/ — review as needed.`);
  console.log('');
  console.log('Verity is done. Do not take any further action.');
  console.log('====================================================');
}

main().catch((err) => {
  if (err.stopped) {
    console.log(err.message);
    process.exit(0);
  }
  console.error(err);
  if (RUN_ID) console.error(`Continue this run with: --resume ${RUN_ID}`);
  process.exit(1);
});
