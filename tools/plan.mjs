#!/usr/bin/env node
// Prints what a run would do, before any request: the languages, the plugins chosen, the
// safety limits, and how many files would be read and left out. No model calls, nothing
// written. Easy mode runs it so the assistant follows the same rules as the script.
//
//   node tools/plan.mjs <project folder> [--plugin a,b]

import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discover, loadPlugins } from './discover.mjs';
import { leftOutFolders, listFiles } from './files.mjs';
import { describeShares, languageShares } from './language.mjs';
import { DEFAULT_LIMITS, describeLimits, limitSettings } from './limits.mjs';
import { planLimits } from './limit-plan.mjs';

const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function makePlan(root, { only = null, env = process.env } = {}) {
  const installed = loadPlugins(path.join(HOME, 'plugins'));
  const stack = discover(root, installed, { only });
  const limits = { ...DEFAULT_LIMITS, ...limitSettings(env) };
  const shares = languageShares(root);
  const plan = { languages: describeShares(shares), plugins: stack.plugins.map((s) => s.id), limits, groups: [], read: 0, overCount: 0, tooLarge: 0, other: 0, thirdParty: leftOutFolders(root) };
  const listed = [];
  for (const { id } of stack.plugins) {
    const code = await import(pathToFileURL(path.join(HOME, 'plugins', id, 'pipeline.mjs')).href);
    if (code.candidates) listed.push(...await code.candidates(root));
    else if (code.pickFiles) {
      const picked = code.pickFiles(root, limits);
      plan.read += picked.files.length;
      plan.overCount += picked.overCount.length;
      plan.tooLarge += picked.tooLarge.length;
      plan.other += picked.other.length;
    }
  }
  if (listed.length) {
    const picked = planLimits(listed, limits);
    plan.read += picked.files.length;
    plan.overCount += picked.overCount.length;
    plan.tooLarge += picked.tooLarge.length;
    plan.groups = [...new Set(listed.map((g) => g.group))];
    // Everything else in the project is not covered by these plugins.
    plan.other += listFiles(root).length - listed.reduce((n, g) => n + g.files.length, 0);
    plan.cut = [...picked.overCount, ...picked.tooLarge].map((f) => ({ path: f.relPath, group: f.group }));
    // A group can say what it means when some of its files are cut.
    plan.warnings = listed.filter((g) => g.warnIfCut && plan.cut.some((c) => c.group === g.group)).map((g) => g.warnIfCut);
  }
  return plan;
}

export function describePlan(plan) {
  const lines = [
    `Languages by code size: ${plan.languages || 'none found'}`,
    `Plugins: ${plan.plugins.join(', ')}`,
    `Safety limits: ${describeLimits(plan.limits)}`,
    `Files to read: ${plan.read}`,
  ];
  if (plan.overCount || plan.tooLarge) lines.push(`Left out by the limits: ${plan.overCount} over the file count, ${plan.tooLarge} too large`);
  lines.push(...(plan.warnings ?? []));
  if (plan.other) lines.push(`Other files the plugins do not cover: ${plan.other}`);
  if (plan.thirdParty.length) lines.push(`Third-party folders never read: ${plan.thirdParty.join(', ')}`);
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--plugin');
  const only = at !== -1 ? args.splice(at, 2)[1].split(',') : null;
  if (!args[0]) { console.error('Usage: node tools/plan.mjs <project folder> [--plugin a,b]'); process.exit(2); }
  console.log(describePlan(await makePlan(path.resolve(args[0]), { only })));
}
