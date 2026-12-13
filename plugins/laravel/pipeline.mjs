// Advanced mode scans for Laravel. Single-context apps are filed as "central",
// because the page and test guidance count central and tenant.

import fs from 'node:fs/promises';
import path from 'node:path';
import { bundle, chunk, collectFiles } from '../../tools/files.mjs';
import { countOf } from '../../tools/pages.mjs';
import { holdSecrets, secretReason } from '../../tools/safety.mjs';
import { splitRoutes } from './route-groups.mjs';

const MODE = 'Multi-context mode.';
const inContext = (items, context) => items.filter((x) => x.context === context).length;

// The groups this plugin reads, and the order a limit cuts them: routes first, migrations
// last, because leaving a migration out makes the schema wrong, not only shorter.
const GROUPS = { routes: 1, models: 2, migrations: 4 };

async function sizes(root, dir, ext = '.php') {
  const found = await collectFiles(path.join(root, dir), { ext });
  return found.map((f) => ({ relPath: path.relative(root, f.absPath).replace(/\\/g, '/'), bytes: Buffer.byteLength(f.content) }));
}

// The files the scans would read, grouped, so the run can apply one limit to all plugins.
export async function candidates(root) {
  const middleware = [];
  for (const rel of MIDDLEWARE) {
    try { middleware.push({ relPath: rel, bytes: (await fs.stat(path.join(root, rel))).size }); } catch { /* not there */ }
  }
  return [
    { group: 'routes', priority: GROUPS.routes, files: [...await sizes(root, 'routes'), ...middleware] },
    { group: 'models', priority: GROUPS.models, files: await sizes(root, 'app/Models') },
    {
      group: 'migrations', priority: GROUPS.migrations, files: await sizes(root, 'database/migrations'),
      warnIfCut: 'Some migrations would be left out, so the tables and columns would be wrong, not only fewer.',
    },
  ];
}

export const usesLimits = true;

export async function scan({ root, step, ask, batchSize, allowed = null, cut = [] }) {
  const keep = (rel) => !allowed || allowed.has(rel);
  const cutFor = (...groups) => cut.filter((c) => groups.includes(c.group)).map(({ path: p, reason }) => ({ path: p, reason }));
  // Files held back for a possible secret, gathered for the step being built.
  let held = [];
  // The files sent for the step being built, as paths from the project root.
  let sentPaths = [];
  const hold = (path_, reason) => {
    held.push({ path: path_, reason });
    console.log(`  ↳ not sent, ${reason}: ${path_}`);
  };
  const php = async (dir, excludeDirs) => {
    const collected = (await collectFiles(dir, { ext: '.php', excludeDirs }))
      .filter((f) => keep(path.relative(root, f.absPath).replace(/\\/g, '/')));
    const found = holdSecrets(collected);
    sentPaths.push(...found.safe.map((f) => path.relative(root, f.absPath).replace(/\\/g, '/')));
    for (const f of found.held) hold(path.relative(root, path.join(dir, f.path)).replace(/\\/g, '/'), f.reason);
    return found.safe;
  };

  await step('models.json', async () => {
    held = [];
    sentPaths = [];
    const base = path.join(root, 'app/Models');
    const groups = [
      ['central', [...await php(path.join(base, 'Central')), ...await php(base, ['Central', 'Tenant'])]],
      ['tenant', await php(path.join(base, 'Tenant'))],
    ];
    const models = [];
    const sent = groups.reduce((n, [, files]) => n + files.length, 0);
    for (const [context, files] of groups) {
      for (const [i, batch] of chunk(files, batchSize).entries()) {
        const result = await ask('model-scanner', `${context} batch ${i + 1}`, [`${MODE} Context: ${context} models only.`, '', bundle(batch)]);
        models.push(...(result.models || []));
      }
    }
    return {
      model_count: models.length,
      central_model_count: inContext(models, 'central'),
      tenant_model_count: inContext(models, 'tenant'),
      models,
      files_read: sent,
      read_paths: sentPaths,
      files_skipped: [...held, ...cutFor('models')],
    };
  });

  await step('routes.json', async () => {
    held = [];
    sentPaths = [];
    const { central, tenant } = splitRoutes(await php(path.join(root, 'routes')));
    console.log(`  ↳ route files: ${central.length} central, ${tenant.length} tenant`);
    let middleware = '';
    let sent = central.length + tenant.length;
    for (const candidate of MIDDLEWARE) {
      if (!keep(candidate)) continue;
      try {
        const text = await fs.readFile(path.join(root, candidate), 'utf8');
        const reason = secretReason(candidate, text);
        if (reason) hold(candidate, reason);
        else {
          middleware = `\n=== MIDDLEWARE CONFIG: ${candidate} ===\n${text}`;
          sent += 1;
          sentPaths.push(candidate);
          break;
        }
      } catch { /* try the next one */ }
    }
    const found = await ask('route-scanner', 'all', [MODE, '=== CENTRAL ROUTES ===', bundle(central), '', '=== TENANT ROUTES ===', bundle(tenant), middleware]);
    return { ...found, files_read: sent, read_paths: sentPaths, files_skipped: [...held, ...cutFor('routes')] };
  });

  await step('schema.json', async () => {
    held = [];
    sentPaths = [];
    const base = path.join(root, 'database/migrations');
    const central = await php(base, ['tenant']);
    const tenant = await php(path.join(base, 'tenant'));
    const tables = async (files, context, key) => {
      const found = [];
      for (const [i, batch] of chunk(files, batchSize).entries()) {
        const result = await ask('schema-scanner', `${context} batch ${i + 1}`, [
          `${MODE} These are ${context.toUpperCase()} migrations only. Produce ${key}.`,
          'Files are in chronological order.', '', bundle(batch),
        ]);
        found.push(...(result[key] || result.central_tables || result.tables || []));
      }
      return found;
    };
    return {
      central_migration_count: central.length,
      tenant_migration_count: tenant.length,
      files_read: central.length + tenant.length,
      read_paths: sentPaths,
      files_skipped: [...held, ...cutFor('migrations')],
      // A migration left out makes the tables and columns wrong, not only fewer.
      migrations_not_read: cutFor('migrations').length,
      central_tables: await tables(central, 'central', 'central_tables'),
      tenant_tables: await tables(tenant, 'tenant', 'tenant_tables'),
    };
  });
}

const MIDDLEWARE = ['app/Http/Kernel.php', 'app/Providers/RouteServiceProvider.php', 'bootstrap/app.php'];

// True when any scan found tenant-side items, the same test the page guidance uses.
export async function multiContext(load) {
  const tenant = [
    (await load('models.json'))?.tenant_model_count,
    (await load('routes.json'))?.tenant_route_count,
    (await load('schema.json'))?.tenant_table_count,
    (await load('nova-resources.json'))?.tenant_resource_count,
  ];
  return tenant.some((n) => n > 0);
}

// "12 tables", or "12 tables (5 central, 7 tenant)" for a multi-context app.
export const withSplit = (multi, total, central, tenant, noun) => (
  multi ? `${countOf(total, noun)} (${central} central, ${tenant} tenant)` : countOf(total, noun));

// The counts shown on the home page, from the scan results.
export async function homeCounts(load) {
  const multi = await multiContext(load);
  const [models, routes, schema] = [await load('models.json'), await load('routes.json'), await load('schema.json')];
  const rows = [];
  if (schema) {
    const central = schema.central_table_count ?? 0;
    const tenant = schema.tenant_table_count ?? 0;
    rows.push(['Database-Schema', withSplit(multi, central + tenant, central, tenant, 'table')]);
  }
  if (models) rows.push(['Models', withSplit(multi, models.model_count ?? 0, models.central_model_count ?? 0, models.tenant_model_count ?? 0, 'model')]);
  if (routes) rows.push(['Routes', withSplit(multi, routes.route_count ?? 0, routes.central_route_count ?? 0, routes.tenant_route_count ?? 0, 'route')]);
  return rows;
}

// What will be held back for safety, known before any request.
export async function preview(root) {
  const files = [];
  for (const dir of ['app/Models', 'routes', 'database/migrations']) {
    for (const f of await collectFiles(path.join(root, dir), { ext: '.php' })) files.push({ ...f, relPath: `${dir}/${f.relPath.replace(/\\/g, '/')}` });
  }
  for (const relPath of MIDDLEWARE) {
    try { files.push({ relPath, content: await fs.readFile(path.join(root, relPath), 'utf8') }); } catch { /* not there */ }
  }
  return holdSecrets(files).held;
}

// One entry per table: columns, indexes and keys from later batches are added.
function mergeTables(tables) {
  const map = new Map();
  const add = (target, extra, key) => {
    const seen = new Set(target.map((x) => x[key]));
    for (const item of extra || []) {
      if (item[key] && !seen.has(item[key])) { target.push(item); seen.add(item[key]); }
    }
    return target;
  };
  for (const table of tables) {
    const name = table.table_name;
    if (!map.has(name)) { map.set(name, { ...table, columns: [...(table.columns || [])] }); continue; }
    const existing = map.get(name);
    add(existing.columns, table.columns, 'name');
    if (Array.isArray(table.indexes)) existing.indexes = add(existing.indexes || [], table.indexes, 'name');
    if (Array.isArray(table.foreign_keys)) existing.foreign_keys = add(existing.foreign_keys || [], table.foreign_keys, 'column');
  }
  return [...map.values()];
}

// Corrects counts and duplicates from the model, and cross-references models with
// migrations. Safe to run again on a resumed run.
export async function finish({ load, save }) {
  const routes = await load('routes.json');
  const list = routes.routes || [];
  routes.route_count = list.length;
  routes.central_route_count = inContext(list, 'central');
  routes.tenant_route_count = inContext(list, 'tenant');
  await save('routes.json', routes);

  const schema = await load('schema.json');
  const { models = [] } = await load('models.json');
  const real = (tables) => mergeTables((tables || []).filter((t) => !t.notes?.includes('No migration file found')));
  schema.central_tables = real(schema.central_tables);
  schema.tenant_tables = real(schema.tenant_tables);
  schema.central_table_count = schema.central_tables.length;
  schema.tenant_table_count = schema.tenant_tables.length;

  const known = new Set([...schema.central_tables, ...schema.tenant_tables].map((t) => t.table_name));
  const baseClasses = new Set(['Model', 'BaseModel', 'AbstractModel']);
  schema.model_only_tables = [];
  for (const model of models) {
    if (!model.table || known.has(model.table) || baseClasses.has(model.class)) continue;
    known.add(model.table);
    schema.model_only_tables.push({
      table_name: model.table,
      model_fqn: model.fqn,
      model_class: model.class,
      context: model.context,
      notes: 'No migration file found. Table confirmed by model definition only.',
    });
  }
  await save('schema.json', schema);
  console.log(`  ↳ routes: ${list.length}; tables: ${schema.central_table_count} central, ${schema.tenant_table_count} tenant; model-only: ${schema.model_only_tables.length}`);
}
