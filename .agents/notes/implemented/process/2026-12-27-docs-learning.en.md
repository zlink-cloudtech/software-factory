# Note: Choosing a primary documentation language and translation direction per project

Status: implemented

## Problem

Projects serve different readers. Requiring every project to maintain both Chinese and English adds work for monolingual teams. When authors can change facts directly in either version, conflicts have no single source of truth.

## Decision

Keep the shared skills and independent review from the [productivity decision](2026-12-27-factory-capabilities.en.md). Under [this repository’s documentation rules](../../../../docs/AGENTS.en.md), the Chinese original defines the facts. Translate it directly into English and update both versions in the same change. Translating directly from the original avoids compounding errors across translations.

Under the [language policy before the refactor](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/doc-policy.mjs), projects could use the `.factory/config.json` file’s `docs` section to set the language list and primary language. The default was English only. The current [manual checker](../../../../src/cli/docs.mjs) checks the Chinese and English manuals shipped with the package without reading legacy ticket settings.

The table records which practices we adopted from a [pinned DeepSeek Harness revision](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc). The [review skill](../../../skills/maintain-docs/SKILL.md) covers subsequent reviews.

| Upstream reference | Adoption and trade-offs |
|---|---|
| [Documentation responsibilities](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/AGENTS.md) and [writing skill](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/SKILL.md) | [factory-docs](../../../../skills/factory-docs/SKILL.md) distinguishes tutorials from reference material and verifies examples and links against the authoritative source for each fact. Page budgets, templates, and site publishing depend on the project's existing tools. |
| [Decision records](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/notes/README.md) | The [note conventions](../../README.en.md) retain four states, six categories, and replacement checks. Archived records stay frozen. Temporary evidence lives separately. |
| [Bilingual conventions](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/i18n/README.md) | Upstream allows drafting in either language. This repository retains translation synchronization and structural checks, with Chinese as its sole primary language. |

## Alternatives

Adopting equal authority for both languages and section-level consistency records would force every project to maintain two languages and extra metadata. Written conventions alone make missing translations and structural drift hard to catch before merging. This repository combines structural checks with independent review of meaning.

## Impact and verification

Run `npm run docs:check` to verify manual links and the structure of both language versions. The command also runs [repository checks](../../../../scripts/check-repo-docs.mjs) for the status and pairing of active notes. With a base commit in `DOCS_BASE`, it also checks that translations changed alongside the originals and that frozen archives remain unchanged. Matching structure cannot establish translation accuracy. Reviewers must still verify conditions, exceptions, terminology, and failure behavior against the primary text.
