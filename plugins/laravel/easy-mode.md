# Laravel: easy mode scans

Used by `START.md`. This covers apps whose `composer.json` requires
`laravel/framework`.

## Context

The app is multi-tenant if its models, routes or migrations are split into
central and tenant folders, it has `routes/tenant.php`, or it uses
`stancl/tenancy`. Tell each prompt which mode applies.

Give the writer `pages.md` as `PAGE_SPECS` and the testers `checks.md` as
`PLUGIN_CHECKS`, both from this folder.

## Scans

Do them in this order.

| Prompt | Read | Save as |
|---|---|---|
| `prompts/model-scanner.md` | `app/Models/**/*.php` | `models.json` |
| `prompts/route-scanner.md` | `routes/**/*.php`, and `app/Http/Kernel.php`, `app/Providers/RouteServiceProvider.php` or `bootstrap/app.php` for middleware | `routes.json` |
| `prompts/schema-scanner.md` | `database/migrations/**/*.php`, in filename order | `schema.json` |

Prompt paths are inside this folder, `plugins/laravel/`.

## Safety limits

The limits are 200 files and 100 KB per file, counted once for all the scans below
and for the Laravel Nova scan, not once for each. If the user gives other numbers,
or says to read everything, use that. Do not open `.env`.

1. Before reading any source, count the files. If the limits would leave nothing
   out, say so and go ahead. Otherwise tell the user the limits and what they
   would leave out, and ask whether to keep them, read everything, or stop. If
   nobody can answer, keep them.
2. If the limits cut files, read in this order: routes, models, Nova resources,
   then migrations in filename order.
3. A migration left out makes the tables and columns wrong, not only fewer. Say
   so to the user, and in `schema.json` set `migrations_not_read` to how many.

A change the user asks for applies to this run only. List every file you did not
read, with the reason, as `START.md` says.

## Check the results

- This folder's `pages.md` and `checks.md` know only `central` and `tenant`. Save any `app` context
  as `central`, and a `tables` list as `central_tables`.
- Set every count to the real length of its list, in total and for central and
  tenant.
- Keep one entry per table, showing its final state after all migrations,
  including dropped and renamed columns.
- Add `model_only_tables` to `schema.json`: each table a model uses that no
  migration creates, with `table_name`, `model_fqn`, `model_class` and
  `context`. Skip base classes.

## Pages

| Page | From |
|---|---|
| `Home.md` | all scan results |
| `Models.md` | `models.json` |
| `Routes.md` | `routes.json` |
| `Database-Schema.md` | `schema.json` and `models.json` |
