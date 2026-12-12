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

## Tests and logs

Add a test with every change. Each command also writes what it prints to its
session log, `logs/<session>/session.log`. A pipeline run is one session. A git
hook is one session, started by `eval "$(node tools/session.mjs <hook>)"`, so the
commands it runs share one log. Sessions never share a file. Git ignores that
folder. A log can name the project
you scanned, so read it before attaching it to an issue.

## Keep project material out

Never commit source code, names or output from any real project, whether or not
you own it. Examples and test fixtures use invented names.

## Before opening a pull request

    npm test
    npm run sweep

A line that is a deliberate example of a path, address or placeholder credential
can end with `sweep:ok`. It does not silence key detection or private names.
