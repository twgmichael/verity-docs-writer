# verity-docs-writer

verity-docs-writer (Verity for short) reads a codebase and drafts wiki pages for it, then tests those pages
against what it read and fixes the errors it finds. Plugins give a stack its own
scans and pages; a general plugin covers the rest.

Status: pre-alpha.

## ⚠️ Remove secrets before you use Verity

Verity reads your source code, and what it reads is sent to an LLM provider, in
easy mode and in advanced mode.

We try to avoid secrets by skipping common secret files, such as `.env` and key
files. This is a precaution, not a guarantee. It cannot catch every secret,
especially one written inside your source code, a configuration file or a
document.

**It is your responsibility to make sure the folder holds no passwords, keys,
tokens or personal data before you use Verity. We accept no responsibility for
credentials or data leaked because a source folder was not properly scrubbed.**

### Use a scrubbed copy

Point Verity at a copy of your project made for this purpose, not your
development or working folder. Good internet and development habits are crucial.

1. Copy the project to a new folder.
2. Remove `.env` and key files, passwords and tokens in code or configuration,
   database dumps, logs and real user data.
3. Check the copy, with a secret scanner if you have one.
4. Give Verity the copy's folder.

If a secret may have been sent, replace it (rotate the key or password). Verity
is provided without warranty or liability, as set out in the [license](LICENSE).

## Get started with your assistant

Open this folder in Claude or ChatGPT's desktop or coding app and type:

> get started

Your assistant explains easy mode (it does the work, no API key) and advanced
mode (the script, with your own key), and asks for your project folder.

### Choose your model for easy mode

A better model gets better results. In easy mode your assistant reads the code,
writes the pages and checks its own work, so the model you pick decides the
quality. Check the model picker before you start: the default may be a small one.

| Range | For example | What to expect |
|---|---|---|
| Small and fast | Claude Haiku, GPT Luna | Most likely to leave things out or get them wrong, and to miss it when checking |
| Mid-range | Claude Sonnet | Recommended |
| Top | Claude Opus | Recommended, especially for large projects. Uses more of your plan |

Mid-range and top models perform best. In one early trial, a mid-range model
wrote more complete and accurate pages than a small one. Whichever you use,
review the drafts before publishing.

## Quick start from the command line

    npm install
    cp .env.example .env      # add an Anthropic or OpenAI key
    node run-verity.mjs --repo /path/to/scrubbed/copy

Drafts are written to a new folder under `drafts/`. Review them before publishing.
Verity only reads your project, and it does not touch your wiki.

Add `--background` (or `-b`) to run detached. Instead of `--repo`, you can set
`VERITY_PROJECT_ROOT`.

## Runs and draft folders

Every run scans afresh and writes to its own folder,
`drafts/<repo-folder>-YYYYMMDD-HHMM/`. A second run in the same minute gets
`-2`. Existing drafts are never overwritten.

| Option | Effect |
|---|---|
| `--resume <folder>` | Continue a stopped run, keeping its finished scans and pages |
| `--out <name>` | Name the folder under `drafts/`; refused if it already has files |
| `--plugin <id>` | Choose plugins yourself, comma-separated, such as `default` |

Pass `--repo` with `--resume` too. Old folders accumulate; delete them by hand,
along with their folders under `state/`.

## Providers

Verity works with Anthropic, OpenAI or both. With one key set, it uses that
provider. To choose an order, in `.env`:

    LLM_PRIMARY_PROVIDER=openai
    LLM_FALLBACK_PROVIDER=anthropic

A failed request is retried, then sent to the fallback. A provider that refuses
its key is skipped for the rest of the run. The log shows which provider and
model answered each request. With a fallback set, your code can be sent to
both companies.

The model each provider uses is set in `models.json`.

## Settings

Set these in `.env` or in your shell.

| Setting | Purpose |
|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | At least one is required |
| `LLM_PRIMARY_PROVIDER` | `anthropic` or `openai` |
| `LLM_FALLBACK_PROVIDER` | The other one, or blank for none |
| `ANTHROPIC_MODEL`, `OPENAI_MODEL` | Use one model for everything on that provider |
| `VERITY_RETRY_ATTEMPTS` | Tries per provider (default 4) |
| `VERITY_MAX_FILES` | Safety limit on files read (default 200, or `all`) |
| `VERITY_MAX_FILE_KB` | Safety limit on file size (default 100, or `all`) |
| `VERITY_BATCH_SIZE` | Files per scanner call (default 8) |
| `VERITY_TIMEOUT_MS` | Request timeout (default 180000) |
| `SWEEP_ON_COMMIT`, `SWEEP_ON_PUSH` | `true` runs the secret scan from the git hooks |
| `LOCAL_TESTING_ON_COMMIT`, `LOCAL_TESTING_ON_PUSH` | `true` runs the tests from the git hooks |
| `AUTO_SIGNOFF` | `true` adds the DCO sign-off to your commits from a git hook |
| `SHADOW_CHECKS` | `true` runs script checks beside the LLM checks and saves both |
| `VERITY_CAPTURE` | `true` saves each prompt and reply in `state/capture/` |
| `SIGNOFF_NAME`, `SIGNOFF_EMAIL` | Who the auto sign-off names. Blank uses your git settings |

## Safety limits

To contain cost and time, general detection reads up to **200 files** of up to
**100 KB** each, application code first and tests last.

- Before the first request, Verity counts your files and says what the limits
  leave out.
- At a terminal it asks whether to keep the limits, read everything, or stop.
  At the file limit it pauses, and `continue` reads the rest.
- With nobody to ask, as in a script, it keeps the limits and lists what it did
  not read.
- To change them, set `VERITY_MAX_FILES` or `VERITY_MAX_FILE_KB` in `.env`. The
  setting stays until you change it. A choice made at the prompt lasts for that
  run.
- To read more after a run, change a setting and `--resume` it. Only the new
  files are read, the pages are written again, and the earlier drafts are kept
  in a `before-resume-` folder.
- In easy mode, tell the assistant what you want.

In advanced mode every scan holds back a file that looks like it holds a key or
password. Verity names these before the first request, and lists every file it
did not read at the top of `Home.md`. No setting or
answer changes that, and the check matches patterns, so it can miss secrets.
The Laravel and Nova plugins do not use the size and count limits.

## Logs

Everything Verity prints is also written, with timestamps, to the log of its
session: `logs/YYYYMMDD-HHMMSS-<kind>-<pid>/session.log`. A session is one
pipeline run, or one git hook with every command it runs. Sessions never share a
file, and a background run writes into its own session. Logs can name your
project, so read one before sharing it.

Each pipeline session also writes `run-summary.json` in its folder, once, at the
end. It counts what the run did: calls, tokens and time by step, files read and
left out, findings kept and dropped, and fix rounds. It holds counts and names
only, with no project code, prompts or replies. If a run is killed, its log has a
start line and no summary. To compare two runs:

    node tools/compare-runs.mjs logs/<session> logs/<other-session>

Two settings add detail, and both are off by default:

- `SHADOW_CHECKS=true` runs the script integrity check beside the LLM check and
  saves both results in `state/shadow/`. The LLM check still decides, and the
  extra call is the cost.
- `VERITY_CAPTURE=true` saves every prompt and reply in `state/capture/`. They
  hold your project's text, so keep that folder private.

## Development

    npm test          # tests
    npm run sweep     # scan this folder for secrets and private names

See [CONTRIBUTING.md](CONTRIBUTING.md) for the hooks and sign-off.

## Limits

- Easy mode works on any project. Dedicated plugins exist for Laravel, Laravel
  Nova and basic Perl; other code gets general detection, which is less detailed.
- General detection and Perl have [safety limits](#safety-limits), and skip binary and
  data files and files that look like they hold secrets. Check what your project
  holds before sending it to a provider.
- A project that matches a plugin is read by that plugin only; other code in the
  same folder is not documented.
- The Perl plugin is new and basic. It does not cover Perl frameworks, and has
  not been run against a real provider.
- Hand-written sections in an existing wiki are not carried into new drafts.

## License

[Apache-2.0](LICENSE)
