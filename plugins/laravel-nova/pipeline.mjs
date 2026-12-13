// Advanced mode scan for Laravel Nova. Runs after the Laravel scans.

import path from 'node:path';
import { bundle, chunk, collectFiles } from '../../tools/files.mjs';
import { holdSecrets } from '../../tools/safety.mjs';
import { multiContext, withSplit } from '../laravel/pipeline.mjs';


// Nova resources come after routes and models, and before migrations, when a limit cuts.
export const usesLimits = true;

export async function candidates(root) {
  const found = await collectFiles(path.join(root, 'app/Nova'), { ext: '.php' });
  return [{
    group: 'nova', priority: 3,
    files: found.map((f) => ({ relPath: path.relative(root, f.absPath).replace(/\\/g, '/'), bytes: Buffer.byteLength(f.content) })),
  }];
}

export async function scan({ root, step, ask, load, batchSize, allowed = null, cut = [] }) {
  await step('nova-resources.json', async () => {
    const held = [];
    const sentPaths = [];
    const php = async (dir, excludeDirs) => {
      const collected = (await collectFiles(dir, { ext: '.php', excludeDirs }))
        .filter((f) => !allowed || allowed.has(path.relative(root, f.absPath).replace(/\\/g, '/')));
      const found = holdSecrets(collected);
      sentPaths.push(...found.safe.map((f) => path.relative(root, f.absPath).replace(/\\/g, '/')));
      for (const f of found.held) {
        const file = path.relative(root, path.join(dir, f.path)).replace(/\\/g, '/');
        held.push({ path: file, reason: f.reason });
        console.log(`  ↳ not sent, ${f.reason}: ${file}`);
      }
      return found.safe;
    };
    const base = path.join(root, 'app/Nova');
    const groups = [
      ['central', [...await php(path.join(base, 'Central')), ...await php(base, ['Central', 'Tenant'])]],
      ['tenant', await php(path.join(base, 'Tenant'))],
    ];
    const models = JSON.stringify(await load('models.json'), null, 2);
    const resources = [];
    const sent = groups.reduce((n, [, files]) => n + files.length, 0);
    for (const [context, files] of groups) {
      for (const [i, batch] of chunk(files, batchSize).entries()) {
        const result = await ask('nova-resource-scanner', `${context} batch ${i + 1}`, [
          `Multi-context mode. Context: ${context} resources only.`, '', '=== models.json ===', models, '', bundle(batch),
        ]);
        resources.push(...(result.resources || []));
      }
    }
    return {
      resource_count: resources.length,
      central_resource_count: resources.filter((r) => r.context === 'central').length,
      tenant_resource_count: resources.filter((r) => r.context === 'tenant').length,
      resources,
      files_read: sent,
      read_paths: sentPaths,
      files_skipped: [...held, ...cut.filter((c) => c.group === 'nova').map(({ path: p, reason }) => ({ path: p, reason }))],
    };
  });
}

// What will be held back for safety, known before any request.
export async function preview(root) {
  const files = await collectFiles(path.join(root, 'app/Nova'), { ext: '.php' });
  return holdSecrets(files.map((f) => ({ ...f, relPath: `app/Nova/${f.relPath.replace(/\\/g, '/')}` }))).held;
}

// The count shown on the home page, from the scan results.
export async function homeCounts(load) {
  const nova = await load('nova-resources.json');
  if (!nova) return [];
  const multi = await multiContext(load);
  return [['Nova-Resources', withSplit(multi, nova.resource_count ?? 0, nova.central_resource_count ?? 0, nova.tenant_resource_count ?? 0, 'resource')]];
}
