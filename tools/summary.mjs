// The run summary: what one pipeline session did, counted by the script. Written
// once, at the end, to logs/<session>/run-summary.json, and never added to. It
// holds counts, names of pages and steps, model names and timings. No project
// code, prompts, replies or file paths.

import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const SCHEMA = 1;
export const SUMMARY_FILE = 'run-summary.json';

// null means the provider did not say, which is not the same as zero.
const add = (total, value) => (Number.isFinite(value) ? (total ?? 0) + value : total);

const emptyStep = () => ({ calls: 0, tokens_in: null, tokens_out: null, ms: 0, retries: 0, failures: 0 });

export function createSummary({ session, command = 'pipeline', dir, now = () => new Date() }) {
  const started = now();
  const context = { phase: 'scan', round: 0, page: null };
  const by_step = {};
  const models = {};
  const totals = emptyStep();
  const providers = { primary: null, fallback: null, models, fallbacks_used: 0, retries: 0, failures: 0 };
  const data = {
    schema: SCHEMA, session, command,
    started: started.toISOString(), ended: null, duration_ms: null,
    status: null, exit_code: null, resumed_from: null,
    run: { run: null, slug: null, mode: 'advanced', plugins: [], major_language: null },
    providers,
    instructions: null,
    limits: null,
    files: null,
    calls: { total: 0, tokens_in: null, tokens_out: null, ms: 0, by_step },
    pages: [],
    tests: [],
    findings: { kept: { errors: 0, warnings: 0 }, dropped: { total: 0, by_reason: {} }, by_check: {}, by_source: { script: 0, llm: 0 }, unresolved: 0 },
    fix: { rounds: 0, fixed: 0, skipped: 0, failed: 0, left: 0 },
    shadow: {},
    outputs: { drafts: null, state: null, log: session },
  };
  let completed = false;
  let written = false;

  // The step a call belongs to: the phase, its round, and what it works on.
  function stepKey(label = '') {
    const name = context.page || String(label).replace(/\s*\[.*\]$/, '').replace(/^.*[\\/]/, '');
    const round = context.round ? `-${context.round}` : '';
    return `${context.phase}${round}:${name}`;
  }

  function step(label) {
    const key = stepKey(label);
    by_step[key] ??= emptyStep();
    return by_step[key];
  }

  // Receives what tools/llm.mjs reports about each request.
  function event(e) {
    const s = step(e.label);
    if (e.type === 'call') {
      const usage = e.usage ?? {};
      for (const target of [s, totals]) {
        target.calls += 1;
        target.ms += e.ms ?? 0;
        target.tokens_in = add(target.tokens_in, usage.input_tokens);
        target.tokens_out = add(target.tokens_out, usage.output_tokens);
      }
      if (e.tier) (models[e.tier] ??= []);
      if (e.tier && e.model && !models[e.tier].includes(e.model)) models[e.tier].push(e.model);
    } else if (e.type === 'retry') {
      s.retries += 1;
      providers.retries += 1;
    } else if (e.type === 'failure') {
      s.failures += 1;
      providers.failures += 1;
    } else if (e.type === 'fallback') {
      providers.fallbacks_used += 1;
    }
  }

  const api = {
    data,
    context,
    stepKey,
    event,
    // Sets what the next calls are counted under.
    enter(phase, { round = 0, page = null } = {}) {
      Object.assign(context, { phase, round, page });
    },
    setRun({ resumed_from, ...values }) {
      Object.assign(data.run, values);
      if (resumed_from !== undefined) data.resumed_from = resumed_from;
    },
    setProviders({ primary, fallback }) {
      providers.primary = primary ?? null;
      providers.fallback = fallback ?? null;
    },
    setLimits(limits) { data.limits = limits; },
    setInstructions(instructions) { data.instructions = instructions; },
    setFiles(files) { data.files = files; },
    setOutputs(outputs) { Object.assign(data.outputs, outputs); },
    setPages(pages) { data.pages = pages; },
    // One test round: per check, the errors and warnings kept, and the errors the
    // script dropped. Findings are tallied as they arrive.
    addTestRound(round, checks) {
      data.tests.push({ round, ...checks });
      const f = data.findings;
      for (const [check, c] of Object.entries(checks)) {
        f.kept.errors += c.errors;
        f.kept.warnings += c.warnings;
        f.dropped.total += c.dropped;
        for (const [reason, n] of Object.entries(c.dropped_reasons ?? {})) f.dropped.by_reason[reason] = (f.dropped.by_reason[reason] ?? 0) + n;
        const t = (f.by_check[check] ??= { errors: 0, warnings: 0, dropped: 0 });
        t.errors += c.errors;
        t.warnings += c.warnings;
        t.dropped += c.dropped;
        f.by_source.llm += c.errors + c.warnings;
      }
    },
    setUnresolved(count) {
      data.findings.unresolved = count;
      data.fix.left = count;
    },
    addFixRound(changes) {
      data.fix.rounds += 1;
      for (const c of changes) {
        if (c.status === 'fixed') data.fix.fixed += 1;
        else if (c.status === 'failed') data.fix.failed += 1;
        else data.fix.skipped += 1;
      }
    },
    // Script and LLM results for one check in one round, from shadow mode.
    addShadow(check, round, { script, llm, both, only_script, only_llm }) {
      const s = (data.shadow[check] ??= { rounds: 0, script_findings: 0, llm_findings: 0, both: 0, only_script: 0, only_llm: 0 });
      s.rounds += 1;
      s.script_findings += script;
      s.llm_findings += llm;
      s.both += both;
      s.only_script += only_script;
      s.only_llm += only_llm;
    },
    complete() { completed = true; },

    // Written once, to a temporary name and then renamed. A summary that exists is
    // never replaced, and a failure to write never stops the run.
    finish(code) {
      if (written) return null;
      written = true;
      const ended = now();
      data.ended = ended.toISOString();
      data.duration_ms = ended - started;
      data.exit_code = code;
      data.status = code === 0 && completed ? 'complete' : (code === 1 ? 'failed' : 'stopped');
      Object.assign(data.calls, { total: totals.calls, tokens_in: totals.tokens_in, tokens_out: totals.tokens_out, ms: totals.ms });
      const file = path.join(dir, SUMMARY_FILE);
      try {
        if (existsSync(file)) return null;
        mkdirSync(dir, { recursive: true });
        const temp = `${file}.tmp`;
        writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
        renameSync(temp, file);
        return file;
      } catch (err) {
        process.stderr.write(`summary: cannot write ${file}: ${err.code || err.message}\n`);
        return null;
      }
    },
  };
  return api;
}
