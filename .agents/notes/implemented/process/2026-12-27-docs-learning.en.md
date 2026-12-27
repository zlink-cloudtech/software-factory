# Note: Choosing a primary documentation language and translation direction per project

Status: implemented

## Problem

Projects serve different readers. Requiring every project to maintain both Chinese and English adds work for monolingual teams. When authors can change facts directly in either version, conflicts have no single source of truth.

## Decision

Keep the shared skills and independent review from the [productivity decision](2026-12-27-factory-capabilities.en.md). Projects set the language list and primary language under `docs` in `.factory/config.json`. The default is English only. See the [operations guide](../../../../docs/operations.en.md#documentation-language) for local overrides. The primary document defines the facts. Translate directly from it into each additional language to avoid compounding errors across translations.

The table records which practices we adopted from a [pinned DeepSeek Harness revision](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc). The [learning process](../../../../docs/evolution.en.md#continuous-documentation-norm-learning) covers subsequent reviews.

| Upstream reference | Adoption and trade-offs |
|---|---|
| [Documentation responsibilities](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/AGENTS.md) and [writing skill](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/SKILL.md) | [factory-docs](../../../../skills/factory-docs/SKILL.md) distinguishes tutorials from reference material and verifies examples and links against the authoritative source for each fact. Page budgets, templates, and site publishing depend on the project's existing tools. |
| [Decision records](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/notes/README.md) | The [note conventions](../../README.en.md) retain four states, six categories, and replacement checks. Archived records stay frozen. Temporary evidence lives separately. |
| [Bilingual conventions](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/i18n/README.md) | Upstream allows drafting in either language. The factory keeps translation synchronization and structural checks, with one primary language per project to make adding further languages easier. |

## Alternatives

Adopting equal authority for both languages and section-level consistency records would force every project to maintain two languages and extra metadata. Written conventions alone make missing translations and structural drift hard to catch before merging. The factory combines ticket diff checks with independent review of meaning.

## Impact and verification

Run `node --test test/docs.test.mjs test/doc-policy.test.mjs test/doc-check.test.mjs` to check links to authoritative documents, note status, configuration, and translation pairing. Matching structure cannot establish translation accuracy. Reviewers must still verify conditions, exceptions, terminology, and failure behavior against the primary text.
