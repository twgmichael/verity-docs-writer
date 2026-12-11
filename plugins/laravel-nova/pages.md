# Laravel Nova: page guidance

Adds to the Laravel page guidance.

### Home.md
- Also give one paragraph on resources, their count (split by context if
  multi-tenant) from `nova-resources.json`, and a link to `[[Nova-Resources]]`

### Nova-Resources.md
- If multi-tenant: open with a callout explaining the Central / Tenant
  split: Central resources manage shared infrastructure; Tenant resources
  manage per-tenant data and are only accessible within a tenant context.
- If single-context: open with a one-sentence summary of what this
  resource set covers — no tenancy language, no Central/Tenant callout
- A summary table at the top: Resource | Context | Model | Field Count | Has Actions
  (omit the Context column if single-context)
- If multi-tenant: a `## Central Resources` section followed by a
  `## Tenant Resources` section
- If single-context: a single `## Resources` section, no context split
- Under each section, one `###` subsection per Nova Resource,
  alphabetical order
- Under each resource:
  - Brief description of what this resource manages
  - Fields table: Name | Type | Label | Required | Notes
  - Relationships table if any relationships exist
  - Actions section if any actions exist
  - Filters section if any filters exist
