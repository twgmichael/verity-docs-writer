// Sorts every file under routes/ into central or tenant. Tenant routes live in
// routes/tenant.php (the stancl/tenancy default) or routes/tenant/. Everything
// else, including the whole of a single-context app, is central.

export function splitRoutes(files) {
  const named = files.map((f) => ({ ...f, relPath: `routes/${f.relPath.replace(/\\/g, '/')}` }));
  const isTenant = (f) => f.relPath === 'routes/tenant.php' || f.relPath.startsWith('routes/tenant/');
  return { central: named.filter((f) => !isTenant(f)), tenant: named.filter(isTenant) };
}
