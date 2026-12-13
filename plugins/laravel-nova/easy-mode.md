# Laravel Nova: easy mode scans

Used with the Laravel guide, when `composer.json` requires `laravel/nova`. Do
this after the Laravel scans.

Add this folder's `pages.md` to `PAGE_SPECS` and its `checks.md` to
`PLUGIN_CHECKS`. The Laravel guide's safety limits cover these files too: they
count with the Laravel files, and the limit is not given again.

| Prompt | Read | Save as |
|---|---|---|
| `prompts/nova-resource-scanner.md` | `app/Nova/**/*.php` and the saved `models.json` | `nova-resources.json` |

The prompt path is inside this folder, `plugins/laravel-nova/`. Save any `app`
context as `central`, and set every count to the real length of its list.

| Page | From |
|---|---|
| `Nova-Resources.md` | `nova-resources.json` |
