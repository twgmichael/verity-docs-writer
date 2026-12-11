# Laravel Nova: test guidance

Adds to the Laravel test guidance. `Nova-Resources.md` is checked against
`nova-resources.json`. Do not cross-check it against `models.json`, and do not
check field counts in summary tables.

# Accuracy

## Nova-Resources.md vs nova-resources.json

For every resource claim in the wiki, verify against `nova-resources.json`:
- Resource `context` (Central / Tenant) matches manifest `context` field → ERROR if wrong
- Field `attribute` names match the manifest → ERROR if wrong
- Field `type` matches the manifest (case-insensitive; `TextArea` = `Textarea`) → ERROR if wrong
- Relationships exist in manifest and type/related_resource match → ERROR if wrong
- Actions listed exist in manifest → ERROR if not found
- Filters listed exist in manifest → ERROR if not found

Resource counts on `Home.md` must match the length of the resource list.

# Completeness

### nova-resources.json checks

For every resource in the manifest:
- [ ] Is there a `###` section for this resource in `Nova-Resources.md`?
- [ ] Is it in the correct context section (`## Central Resources`
      or `## Tenant Resources`) matching its `context` field?
- [ ] Is every field for this resource represented in the fields table?
- [ ] Is every action listed?
- [ ] Is every filter listed?
- [ ] Is every relationship listed?
- [ ] Does the resource appear in the summary table at the top?

# Integrity

If the project is multi-tenant, WARNING when `Nova-Resources.md` lacks a
`## Central` or a `## Tenant` heading.
