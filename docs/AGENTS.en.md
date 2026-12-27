# Rules for docs/

Use `docs/` for verified, current facts that will remain useful. See [factory-docs](../skills/factory-docs/SKILL.md) for writing, ownership, and note conventions. This file covers decisions specific to this directory.

## Current documentation

| File | Type | Scope |
|---|---|---|
| [operations.en.md](operations.en.md) | Reference | Commands, configuration, installation, and runtime behavior |
| [pipelines.en.md](pipelines.en.md) | Reference | Pipeline contracts and milestone acceptance |
| [storage.en.md](storage.en.md) | Reference | Project identity, migration, backups and analysis |
| [architecture.en.md](architecture.en.md) | Reference | Module structure and platform adapters for contributors extending the factory |
| [evolution.en.md](evolution.en.md) | Reference | Retrospectives and criteria for promoting knowledge |
| [documentation.en.md](documentation.en.md) | Reference | Document types, ownership and link checks |
| [specification.en.md](specification.en.md) | Reference | Requirement types, clarification, independent checks and issue creation |
| [product/index.en.md](product/index.en.md) | Reference | Example product requirements and acceptance boundaries |

Keep first-time setup in the root [README](../README.en.md). Record the reasons for decisions in [.agents/notes/](../.agents/notes/README.en.md) and keep them out of `docs/`.

## Directory rules

- Refer or link to `factory help`, `src/contract.mjs`, and `teams/` for commands and roles. Avoid duplicate lists.
- When a source change affects behavior, update the relevant documentation in the same ticket and run `npm run check`.
- Before adding a page, check whether an existing one fits. Verify the documents shipped in the package with `npm pack --dry-run` before release.
- Keep retrospective and acceptance evidence in `.agents/notes/` until it meets the [promotion criteria](evolution.en.md#promotion-gate).
- Chinese is the primary language. Translate the Chinese original into English and keep the translation in sync in the same ticket. Preserve commands, paths, and identifiers.
