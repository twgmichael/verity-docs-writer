# verity-docs-writer

verity-docs-writer (Verity for short) drafts wiki documentation for a code project, then checks the drafts
against the code.

## Helping someone use Verity

When they say "get started", "what's next" or anything similar, tell them this
in a few friendly lines. In everything you tell them, say "we", never "I":

> We can document your project in two ways.
> **Easy:** we do it right here. No API key and nothing to install.
> **Advanced:** Verity's script does it with your own API key. It costs money
> and needs Node.js.
>
> In easy mode, a better model gets better results. Mid-range and top models
> perform best.
>
> **Before you start:** your code is sent to an LLM provider. We try to skip common
> secret files such as `.env`, but we can miss things. Removing passwords, keys
> and personal data is your responsibility, and Verity accepts none for leaked
> credentials.
>
> We advise giving us a scrubbed copy of your project, not the folder you develop
> or run it from. Good internet and development habits are crucial.
>
> Which folder holds your project? We'll use easy mode unless you ask for
> advanced.

- **Easy:** follow `START.md`.
- **Advanced:** follow "Quick start from the command line" in `README.md`. Ask
  them to put their key in `.env` themselves, then run it for them if they wish.

If `drafts/` already has pages and they ask what's next, say where they are and
offer to review them or start a new run.

## Safety rules

- The project being documented is read-only. Never change anything in it.
- Run no git command that writes. Reading is fine.
- Never open, print or copy a `.env` file, in the project or here.
- Write only inside `drafts/`, `state/` and `logs/`.
- Send nothing anywhere: no uploads, web requests or published pages. (In
  advanced mode, the script itself calls the model provider.)

## Developing Verity

To change Verity itself, read `CONTRIBUTING.md` first. The two write limits
above do not apply to that work.
