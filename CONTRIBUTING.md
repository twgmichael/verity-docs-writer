# Contributing to verity-docs-writer

## Layout

| Path | Contents |
|------|----------|
| `AGENTS.md`, `CLAUDE.md` | What a user's assistant reads first. Keep them short |
| `START.md` | Easy mode steps |
| `run-verity.mjs` | Advanced mode pipeline |
| `prompts/` | Generic prompts: discovery, writer, testers and fixer |
| `plugins/` | Stack plugins: detection, scanner prompts, scan code, page and test guidance |
| `tools/`, `githooks/` | Providers, run folders, logging, scanner and hooks |
| `test/` | Tests (`node:test`) |
| `dev-tools/` | For developing Verity: the prompt changelog `PROMPTS.log`, and checks before and after a run |
| `models.json` | Maps the `fast` and `standard` tiers to each provider's models |
| `logs/`, `state/`, `drafts/` | Per-run output (git-ignored) |

## Rules

Nothing at the top level names a language or framework; that belongs in a plugin.
`run-verity.mjs` and the prompts in `prompts/` do not meet this yet.

1. The scanned project is read-only.
2. Verity writes only to `state/`, `drafts/` and `logs/`, and an agent only to
   the current run's folder.
3. Only the repository owner may run git commands that write. Hooks, CI,
   chatbots and agents have read-only access.
4. Agents make no network requests. The pipeline calls the configured model
   providers through `tools/llm.mjs`, and nowhere else.
5. A tester writes its report even when it finds nothing.
6. No source code, names or output from any scanned or reference project may be
   committed. Examples and test fixtures use invented names.
7. Every change comes with a test. Run `npm test` before calling work done.
8. Everything that runs is logged: call `startLog` from `tools/log.mjs` at each
   entry point, and report actions, model calls and failures with `console`.
   Never log keys, file contents or matched private text.

## Sign your commits (DCO)

Contributions are accepted under the [Developer Certificate of
Origin](https://developercertificate.org). By signing off, you certify that you
wrote the change or otherwise have the right to submit it under this project's
Apache-2.0 license.

Add the sign-off with:

    git commit -s

Tools without that option, such as GitHub Desktop, can use the hook instead. Set
`AUTO_SIGNOFF=true` in your `.env` after installing the hooks, and it adds the
line from your git `user.name` and `user.email`, or from `SIGNOFF_NAME` and
`SIGNOFF_EMAIL` in `.env` if you set them. It is off by default. Adding
the line by hand or with the hook means the same thing: you are making the
certification above.

## Install the hooks

Run these once in your clone:

    npm install
    sh tools/install-hooks.sh

The hooks always check the sign-off. Scanning for secrets and private
information, and running the tests, are off by default. To enable them, add to
your `.env`:

    SWEEP_ON_COMMIT=true
    SWEEP_ON_PUSH=true
    LOCAL_TESTING_ON_COMMIT=true
    LOCAL_TESTING_ON_PUSH=true
    AUTO_SIGNOFF=true

If you installed the hooks before, run the installer again. It updates a hook that
is already Verity's own, and leaves any other hook alone.

The tests run against your working files, including changes you have not staged.
CI always runs the tests, the scan and the sign-off check.

To also block names that must never appear, list them one per line in
`.sweep-private`. Git ignores that file. The scanner prints how many terms it
loaded. In CI it fails if there are none; pull requests from forks cannot read
the repository secret, so that check currently fails for them.

## Changing prompts

The prompts and the other files that steer the model are instruction files: `prompts/`,
each plugin's `prompts/`, `pages.md`, `checks.md`, `easy-mode.md` and `manifest.json`,
plus `models.json`, `START.md`, `AGENTS.md` and `CLAUDE.md`. A small edit can change
every page, so each change is recorded.

1. **Log it.** Add an entry to `dev-tools/PROMPTS.log` in the same commit as the
   change, however small: the date, the file, what changed, why, and whether it is
   committed. The header of the file gives the format. Write the reason in general
   terms. Never put a project name, run name or anything from a scanned project in it.
2. **Check before a run.** `node dev-tools/check.mjs` lists instruction files that are
   not committed, so a run is not made with a prompt that is in no commit.
3. **Check after a run.** Every advanced run records a hash of the instruction files it
   used in its `run-summary.json`. `node dev-tools/worse.mjs` compares a run with the
   latest comparable earlier run that used different files, lists which files differ,
   and says whether the run got worse. Add your own notes to the `verdict.md` it writes
   in the session's `logs/` folder.

A verdict of "worse" means look closer, not that the change is wrong: one run varies.
Details are in `dev-tools/README.md`.

## Tests and logs

Add a test with every change. Each command also writes what it prints to its
session log, `logs/<session>/session.log`. A pipeline run is one session. A git
hook is one session, started by `eval "$(node tools/session.mjs <hook>)"`, so the
commands it runs share one log. Sessions never share a file. Git ignores that
folder.
Nothing a round writes is overwritten. Under `state/doc-tests/<project>/<run>/`,
each test round keeps its reports and the pages as the testers saw them in
`round-N/`, each fix round its summary there too, and `tidied/` holds a page as it
was before the script changed it. The files beside them are the latest round's. A log can name the project
you scanned, so read it before attaching it to an issue.

## Keep project material out

Never commit source code, names or output from any real project, whether or not
you own it. Examples and test fixtures use invented names.

## Before opening a pull request

    npm test
    npm run sweep

A line that is a deliberate example of a path, address or placeholder credential
can end with `sweep:ok`. It does not silence key detection or private names.
