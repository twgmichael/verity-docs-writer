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
