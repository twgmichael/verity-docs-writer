# dev-tools

Tools for people developing Verity. Nothing here is needed to run Verity.

The prompts and other instruction files are what steer the model, so a small edit
can change every page. These tools record each change and show whether a run got
worse after one.

| File | What it is for |
|---|---|
| `PROMPTS.log` | The changelog of every instruction file. Every change gets an entry, however small. See [CONTRIBUTING.md](../CONTRIBUTING.md) |
| `check.mjs` | Before a run: lists instruction files that are not committed and asks "Continue? (Y/n)" |
| `worse.mjs` | After a run: compares it with an earlier comparable run and says whether it got worse |

## check.mjs

    node dev-tools/check.mjs [--repo <folder>] [--plugins laravel,laravel-nova]

Asks git (`git status`, read-only) which instruction files differ from the last
commit. It lists them and asks whether to go on. Exit 0 means go on, 1 means you said
no. With no terminal, or without git, it says so and goes on. Without `--plugins` it
checks every plugin's files.

## worse.mjs

    node dev-tools/worse.mjs [session] [--baseline <session>] [--repo <folder>]

Reads the run summaries in `logs/` and compares the newest run (or the one you name)
with the latest earlier run that is comparable: the same project, provider and
standard model, status `complete`, not resumed, and using different instruction files.
It lists the instruction files that differ and prints both runs side by side. It
writes `logs/<session>/verdict.md`, with a section for your own notes, which is kept
if you run it again.

The verdict is **worse** if any of these hold:

- the run did not complete
- errors remain at the end
- a page that existed before is missing, or is under half its size
- the script and LLM integrity checks agreed before and now differ
- warnings or dropped findings in the last test round rose by more than half (from nothing, by two or more)

The run summary's own warning and dropped totals add up every round, so a run with fix
rounds would always look worse. The tool compares the last round and shows both.

Calls, tokens and fix rounds are shown but never decide the verdict, because they
vary from run to run. One run on each side cannot prove a change helped or hurt:
"worse" means look closer, and "not worse" means no hard signal.

Exit 0 not worse, 1 worse, 2 no comparison (no baseline yet, or the run is resumed).

## PROMPTS.log

The record of every change to an instruction file: the shared prompts, each plugin's
prompts, `pages.md`, `checks.md`, `easy-mode.md`, `manifest.json`, `models.json`,
`START.md`, `AGENTS.md` and `CLAUDE.md`. Add the entry in the same commit as the
change. The file's header gives the entry format. Keep entries free of project names,
run names and anything from a scanned project.

## Tests

`npm test` runs these tools' tests along with the rest.
