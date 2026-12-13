# Laravel: test guidance

Adds to the testers' general rules. "Multi-tenant" means any `tenant_*_count`
in the scan results is above 0.

# Accuracy

| Page | Check against |
|---|---|
| `Database-Schema.md` | `schema.json` |
| `Models.md` | `models.json` |
| `Routes.md` | `routes.json` |
| `Home.md` | all scan results, counts only |

## What NOT to Check

- Do NOT flag a model for referencing a table that is absent from `schema.json`
- Do NOT flag a migration table for having no model in `models.json`
- Do NOT compare trait names against stancl/tenancy or any other framework knowledge
- Do NOT use training-data knowledge about Laravel conventions to infer what should exist
- Do NOT cross-reference `models.json` against `schema.json`

## Database-Schema.md vs schema.json

For every table claim in the wiki, verify against `schema.json`:
- Table under `## Central Database` exists in `central_tables` OR `model_only_tables` → ERROR if in neither
- Table under `## Tenant Database` exists in `tenant_tables` → ERROR if not found
- Table documented under the wrong database section → ERROR
- For tables in `central_tables` or `tenant_tables`: column types and nullability match → ERROR if wrong
- For tables in `model_only_tables`: wiki documenting columns is an ERROR (no column data in manifest);
  wiki noting "no migration found" is correct
- If a section explicitly notes migration history ("added in [year]"), column discrepancies → WARNING only

## Models.md vs models.json

For every model claim in the wiki, verify against `models.json`:
- Model `context` (Central / Tenant) matches manifest `context` field → ERROR if wrong
- Model documented under the wrong context section → ERROR
- `table` name matches manifest `table` field → ERROR if wrong
- `tenant_aware` status matches manifest → ERROR if wrong
- Traits listed in wiki that are NOT in the manifest `traits` array → ERROR
- Traits in manifest that are NOT documented in wiki → WARNING
- Relationships listed in wiki that are NOT in manifest `relationships` array → ERROR
- `related_model` and relationship type match the manifest → ERROR if wrong

## Routes.md vs routes.json

For every route claim in the wiki, verify against `routes.json`:
- Route `context` (Central / Tenant) matches manifest `context` field → ERROR if wrong
- Route documented under the wrong context section → ERROR
- HTTP method matches manifest → ERROR if wrong
- Controller matches manifest → ERROR if wrong

## Home.md vs manifests (counts only)

- Central table count matches `schema.json` `central_table_count`
- Tenant table count matches `schema.json` `tenant_table_count` (multi-tenant only)
- Model count matches `models.json` model array length
- Central route count matches `routes.json` `central_route_count`
- Tenant route count matches `routes.json` `tenant_route_count` (multi-tenant only)
- Count discrepancies → ERROR
- In a single-context project the tenant counts are all 0. The pages say nothing about
  tenants, so never report a tenant count of 0 as missing.

## Narrative & Architecture Claims (all pages)

This check exists because narrative/architectural sentences (unlike field
counts or relationship links) have no single manifest data point to
diff against — a page can assert something false about the project's
overall architecture without contradicting any specific manifest field,
which the per-page checks above will never catch. Check it separately,
on every page, in addition to the per-page checks above:

- First, determine the project's actual tenancy status from the manifests:
  **single-context** if every `tenant_*_count` field across all
  manifests (`tenant_model_count`,
  `tenant_route_count`, `tenant_table_count`) is `0`; **multi-tenant** if
  any of them is greater than 0.
- If the project is **single-context** and any page's prose (not just
  section headings) asserts or implies multi-tenancy — e.g. mentions
  "tenant", "tenancy middleware", "per-tenant database", a "Central/Tenant
  split", or `stancl/tenancy` as if it exists — that sentence is
  fabricated. → ERROR. Cite the manifest counts that prove single-context
  (e.g. "tenant_model_count, tenant_route_count,
  tenant_table_count are all 0 across every manifest") as
  `what_manifest_says`.
- If the project is **multi-tenant** and a page's prose asserts the
  project is single-context or omits the tenancy split entirely where the
  Formatting Rules require it → ERROR, same citation approach.
- This check is about **prose claims**, not section headings — an
  `integrity-checker`-style check for heading presence does not satisfy
  this check. A page can have a `## Central Routes` heading with zero
  routes in it and still be making a false prose claim in the callout text
  above it; check the actual sentences, not just structure.

# Completeness

### models.json checks

For every model in the manifest:
- [ ] Is there a `###` section for this model in `Models.md`?
- [ ] Is it in the correct context section (`## Central Models`
      or `## Tenant Models`) matching its `context` field?
- [ ] Is every relationship method listed?
- [ ] Are local scopes listed (if any exist)?
- [ ] Are notable casts documented (array, json, encrypted types)?
- [ ] If multi-tenant: is `tenant_aware` status documented?

### schema.json checks — Central Database

For every table in `central_tables`:
- [ ] Is there a `###` section for this table under `## Central Database`
      in `Database-Schema.md`?
- [ ] Is every column listed in the columns table?
- [ ] Are foreign keys documented?
- [ ] Does the Central Database ER diagram include this table?
      → WARNING only if absent (ER diagrams are overviews; omission is not a blocking error)

### schema.json checks — Tenant Database

For every table in `tenant_tables`:
- [ ] Is there a `###` section for this table under `## Tenant Database`
      in `Database-Schema.md`?
- [ ] Is every column listed in the columns table?
- [ ] Are foreign keys documented?
- [ ] Does the Tenant Database ER diagram include this table?
      → WARNING only if absent (ER diagrams are overviews; omission is not a blocking error)

### schema.json checks — model_only_tables

These are tables confirmed by a model definition but with no migration file.
They are orphan code items — not documentation errors.

For every entry in `model_only_tables`:
- [ ] Is there a `###` section for this table in `Database-Schema.md`
      under the appropriate context section?
      → WARNING if absent (not ERROR — the missing migration is the real issue)
- [ ] Does the section note that no migration was found?
      → WARNING if columns are documented without a "no migration" note

### routes.json checks

For every route in the manifest:
- [ ] Does the route URI appear in the correct context section of `Routes.md`
      (`## Central Routes` or `## Tenant Routes`) matching its `context` field?
  (Group-level checking is acceptable — if `/api/v1/products` routes
   are listed as a group with all methods, that counts as covered)

### Home.md checks

- [ ] Is the central table count stated and does it match?
- [ ] If multi-tenant: is the tenant table count stated and does it match?
- [ ] Is the model count stated and does it match?
- [ ] If multi-tenant: is the multi-tenant architecture mentioned?
- [ ] Is every other page linked from Home?

# Integrity

Only if the project is multi-tenant, WARNING when:
- `Models.md` or `Routes.md` lacks a `## Central` or a `## Tenant` heading
- `Database-Schema.md` lacks `## Central Database` or `## Tenant Database`

A single-context project needs none of these headings.
