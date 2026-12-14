# Laravel: page guidance

Adds to the page writer's general rules.

## Architecture Detection (apply before writing any page)

Determine whether this project is multi-tenant **from the manifest data
itself, never by assumption**. Look at the `tenant_*_count` fields already
present in the manifests you were given (e.g. `tenant_model_count`, `tenant_route_count`, `tenant_table_count`).

- **Single-context** (no tenancy): every `tenant_*_count` field across all
  manifests you received is `0`. In this case: do not open with a
  Central/Tenant callout, do not split sections into "Central X" / "Tenant
  Y", do not mention tenancy middleware, per-tenant databases, or
  stancl/tenancy anywhere on the page — none of that exists in this
  project, and stating otherwise is fabrication, not documentation. Use a
  single flat section instead (e.g. `## Routes`,
  `## Tables`, `## Models`).
- **Multi-tenant**: at least one `tenant_*_count` field is greater than 0.
  In this case, follow the Central/Tenant instructions in each page's
  section below as written.

This determination is per-run, not per-page — check it once against the
full `MANIFESTS` you were given and apply it consistently across whichever
page you are writing.

## Code and sources

- Code language tags include `php`.
- Copy traits verbatim from the `traits` array. Never add framework or package
  traits that are not listed.
- For each `model_only_tables` entry in `schema.json`, write a stub section with
  no invented columns and this callout:
  > ⚠️ **Note:** No migration file found for this table. Column details unavailable from static analysis.

## Pages

### Home.md
- One paragraph per major area: Schema, Models, Routes
- If multi-tenant (see Architecture Detection): note the central database
  (shared) + per-tenant databases (one per tenant) architecture
- If single-context: do not mention tenancy, central/tenant databases, or
  stancl/tenancy anywhere on this page
- A quick-reference table linking to all other wiki pages
- If multi-tenant: count of tables, models, and routes broken
  down by central vs tenant context (from manifests)
- If single-context: a flat total count of tables, models, and
  routes — no central/tenant breakdown
- No deep details — Home links out to detail pages

### Database-Schema.md
- If `schema.json` has `migrations_not_read` above 0, say so in one sentence at
  the top of the page: that many migrations were not read, so the tables and
  columns may be wrong or incomplete.
- If multi-tenant: open with a callout explaining the two-database
  architecture: the central database is shared across all tenants; each
  tenant has an isolated database with the tenant schema.
- If single-context: open with a one-sentence summary of the database
  architecture — no mention of tenants, no two-database language
- If multi-tenant:
  - `## Central Database` section:
    - ER diagram showing central tables and their relationships
    - One `###` section per central table, alphabetical order
    - Under each table: columns table, indexes, foreign keys
  - `## Tenant Database` section:
    - ER diagram showing tenant tables and their relationships
    - One `###` section per tenant table, alphabetical order
    - Under each table: columns table, indexes, foreign keys
  - Pivot tables in a `### Pivot Tables` subsection within the
    appropriate database section
- If single-context:
  - A single `## Tables` section, no central/tenant split:
    - ER diagram showing all tables and their relationships
    - One `###` section per table, alphabetical order
    - Under each table: columns table, indexes, foreign keys
  - Pivot tables in a `### Pivot Tables` subsection within that section
- `## Model-Only Tables` section (only if `model_only_tables` is non-empty):
  - One `###` section per entry (if multi-tenant, grouped by the entry's
    context; if single-context, no grouping)
  - Each section contains only the model FQN and the "no migration found" callout
  - Do not document columns, indexes, or foreign keys (none available)

### Tables a migration only alters (all pages that list tables)
- Some tables appear in the scan only because a migration alters them if they
  already exist (for example, adds indexes), with no create statement and no
  columns in the scan. The scan cannot show that they exist in the database.
- Do not give each of these its own `###` section, and do not put them in the
  ER diagram. Write one note under the tables section: how many there are,
  what the migration does to them, that their columns, keys and foreign keys
  are not in the scan, and a single line listing their names.
- Never invent columns, keys or relationships for them.

### Models.md
- If multi-tenant: open with a callout explaining the Central / Tenant
  model split
- If single-context: open with a one-sentence summary of what this model
  set covers — no tenancy language, no Central/Tenant callout
- If multi-tenant: a `## Central Models` section followed by a
  `## Tenant Models` section
- If single-context: a single `## Models` section, no context split
- Under each section, one `###` subsection per model, alphabetical order
- Under each model:
  - Table name it maps to
  - `tenant_aware: true/false` noted inline only if multi-tenant; omit
    this line entirely if single-context (the field is meaningless there)
  - Traits listed (with brief note on tenancy-related ones only if
    multi-tenant)
  - Relationships table: Method | Type | Related Model
  - Scopes section if local scopes exist
  - Casts table if casts are defined

### Routes.md
- If multi-tenant: open with a callout explaining the Central / Tenant
  route split: Central routes handle shared infrastructure; Tenant routes
  are initialized with tenant context via tenancy middleware.
- If single-context: open with a one-sentence summary of what these routes
  cover — no tenancy language, no mention of tenancy middleware
- If multi-tenant: summary table at top with total route count, central
  count, tenant count, auth-required count
- If single-context: summary table at top with total route count and
  auth-required count only — no central/tenant columns
- If multi-tenant: a `## Central Routes` section followed by a
  `## Tenant Routes` section
- If single-context: a single `## Routes` section, no context split
- Within each section, group by file or prefix, then list in a table:
  Method | URI | Name | Controller | Auth Required
- If multi-tenant: note the tenant identification middleware applied to
  tenant routes. If single-context: do not mention tenancy middleware —
  none exists in this project.
