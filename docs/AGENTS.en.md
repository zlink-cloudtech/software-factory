# Rules for docs/

Use `docs/` for verified, current facts that will remain useful. See [factory-docs](../skills/factory-docs/SKILL.md) for writing, ownership, and note conventions. This file covers decisions specific to this directory.

## Current documentation

| File | Type | Scope |
|---|---|---|
| [architecture.en.md](architecture.en.md) | Reference | System architecture, key workflows, data model, interface design, risks and mitigations |
| [quality-and-testing.en.md](quality-and-testing.en.md) | Reference | Quality goals, test design, existing evidence and coverage gaps |
| [operations.en.md](operations.en.md) | Reference | Factory CLI installation and removal, diagnostics, and queries |
| [guide/README.en.md](guide/README.en.md) | Tutorial | Start a run, follow progress, inspect results, and handle interruptions |

Keep first-time setup in the root [README](../README.en.md). Record the reasons for decisions in [.agents/notes/](../.agents/notes/README.en.md) and keep them out of `docs/`.

## Directory rules

- Refer or link to `factory help`, `src/contract.mjs`, and `teams/` for commands and roles. Avoid duplicate lists.
- When a source change affects behavior, update the relevant documentation in the same ticket and run `npm run check`.
- Before adding a page, check whether an existing one fits. Verify the documents shipped in the package with `npm pack --dry-run` before release.
- Keep retrospective and acceptance evidence in `.agents/notes/` until it meets the [promotion criteria](../.agents/notes/README.en.md#promotion-gate).
- Chinese is the primary language. Translate the Chinese original into English and keep the translation in sync in the same ticket. Preserve commands, paths, and identifiers.
