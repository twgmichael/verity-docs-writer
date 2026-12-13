# General: easy mode scans

Used by `START.md` for code no other plugin covers, in any language.

## Scans

| Prompt | Read | Save as |
|---|---|---|
| `prompts/source-scanner.md` | the source, package and build files no other plugin covers | `source.json` |

The prompt path is inside this folder, `plugins/default/`.

Skip dependencies, build output, generated and binary files.

Read only the major language: the one with the most code by size, not counting
templates, markup, styles, data and documentation. Say which you chose, for
example "Perl 82%, shell 18%: using Perl". Code in other languages is listed as
not read, not documented.

Never read or send a file holding keys, passwords or database data. The user
cannot override this; do not offer to.

## Safety limits

The limits are 200 files and 100 KB per file. If the user gives
other numbers, or says to read everything, use that. Do not open `.env`.

1. Before reading any source, count the files and their approximate size. If the
   limits would leave nothing out, say so and go ahead. Otherwise tell the user
   the limits and what they would leave out, and ask whether to keep them, read
   everything, or stop. If nobody can answer, keep them.
2. Read application code first and tests last, starting with entry points.
3. At the file limit, save your results, say how many files are left, and ask
   whether to continue. If so, read only those, then add to the saved results.

A change the user asks for applies to this run only. List every file you did
not read, with the reason.

## Check the results

- Every component, entry point and data item names a file that exists.
- Counts equal the lengths of their lists.

## Pages

| Page | From |
|---|---|
| `Home.md` | all of `source.json` |
| `Components.md` | `components` and `dependencies` |
| `Entry-Points.md` | `entry_points` |
| `Data.md` | `data` |

Leave out a page whose list is empty, and do not link to it.

Say on `Home.md` that these pages came from general detection and may be less
detailed or less accurate than a dedicated plugin would produce.
