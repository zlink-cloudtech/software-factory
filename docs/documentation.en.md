# Where to edit documentation and how to check it

<a href="documentation.md">简体中文</a> · <a href="documentation.en.md">English</a>

Suppose a blocked ticket now displays a new error. Operators need a way to recover. Maintainers need to know which code made the decision. Put recovery steps in the [runbook](operations.en.md#continuous-operation-and-recovery) and explain the decision in the [architecture guide](architecture.en.md#workflow-core). A link from the home page helps first-time readers find the answer.

## Before submitting a change

1. **Editing an existing page.** Find the source by [reader question](#where-facts-live-in-this-project). Write the Chinese text in `X.md` and update `X.en.md` alongside it. Keep commands, arguments, and code blocks identical.
2. **Adding or moving a page.** Decide [whether to split the content](#reading-paths-and-when-to-split-a-page), then check the [manifest and incoming links](#page-manifest-and-incoming-links). Check old links after changing a heading too.
3. **Checking from the repository root.** The second command below assumes the remote-tracking branch `origin/main` is the base. Use the actual base commit for your change to check that translations were updated with it.

```sh
factory docs check
factory docs check --base "$(git rev-parse origin/main)"
```

After you see `ok: true`, follow the links from both home pages. For example, after editing native group dispatch, check that the [group operations link](operations.en.md#orca-run) lands in the right section and that readers can distinguish a bound group from a completed ticket. Structural checks cannot detect a mistranslation of those two outcomes.

If a check fails, start with the file in `issues`. For a missing or stale translation, check [language settings](operations.en.md#documentation-language). For a path or fragment error, see [link rules](#local-reference-checks). See [document types and tiers](#document-types-and-tiers) for the distinction between tutorials and references.

## Where facts live in this project

Explain each fact in full on the page that owns it. Elsewhere, say when readers need that information and link to the relevant section. To verify behavior, use the table to locate the relevant code or configuration.

| Reader question | Owner and evidence |
|---|---|
| How does a new user submit a ticket? | The root [README](../README.en.md#getting-started) covers setup. [Codex](codex-guide.en.md), [Orca](orca-guide.en.md) and [DSH](dsh-guide.en.md) each have a walkthrough for submitting and tracking a request |
| Which problem does the product solve, and what is in scope for acceptance? | The [example product overview](product/index.en.md#acceptance-boundaries) illustrates goals and boundaries. Use the relevant product knowledge base for an actual ticket |
| How do commands, configuration defaults, and recovery work? | The [operations manual](operations.en.md#configuration-and-permissions) explains configuration and permissions. The [recovery section](operations.en.md#continuous-operation-and-recovery) covers failures. Verify commands against the [CLI entry point](../bin/factory.mjs) |
| How do I clarify a request, schedule work, or find records? | [Specifications](specification.en.md) covers questions and Issue creation, [pipelines](pipelines.en.md) covers handoffs, and [storage](storage.en.md) covers data location and migration |
| Which module or role owns a stage? | The [architecture guide](architecture.en.md#workflow-core) maps the modules. The [workflow contract](../src/contract.mjs) and [team template](../teams/standard.json) define stages, permissions, and roles |
| How are deliverables accepted, and which retrospective findings can enter long-term documentation? | The [delivery branches](evolution.en.md#productivity-branches-and-document-delivery) and [promotion gate](evolution.en.md#promotion-gate) explain the review requirements |
| Which instructions always apply, and where do writing procedures belong? | [Root instructions](../AGENTS.en.md) apply throughout the repository. [Documentation rules](AGENTS.en.md) record local choices. The [writing skill](../skills/factory-docs/SKILL.md) owns reusable procedures |
| Why did we make this choice, and where is the original evidence? | [Decision notes](../.agents/notes/README.en.md#when-to-write-a-decision-note) preserve rationale, alternatives, and gaps in verification. [Evidence directories](../.agents/notes/README.en.md#evidence-directories) hold temporary records |

## Reading paths and when to split a page

Under the [page hierarchy conventions](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/references/structure-hierarchy.md), a parent page explains what its immediate children cover and when to choose each one. A directory index links to each direct child by purpose. Keep invocation details close to the implementation, package contracts beside the package, and generated catalogs up to date through their generators.

When an example explains a single parameter, place it beside that parameter. When readers need a complete walkthrough and maintainers need to look up many options individually, split the tutorial and reference. Link each step to the options it uses. Independent search needs, maintenance schedules, or verification methods can also justify a separate page.

## Update a diagram

Edit the `.drawio` source in `docs/images/` with draw.io. For a UI walkthrough, keep the original screenshot and edit the markers on top of it. Export to a PNG with the same base name and reference that PNG from Markdown. Commit the source and export together.

For example, export `workflow.drawio` and `workflow.en.drawio` to `workflow.png` and `workflow.en.png`. Open the [workflow page](architecture.en.md#workflow-core) in both languages and check labels and arrowheads at reading size. Use `npm pack --dry-run` to confirm that the package includes the images.

## Page manifest and incoming links

This repository uses repository-relative paths in `docs/.factory-pages.json` to register the primary root `README.md` and the primary human-facing pages under `docs/`. Examples include `"README.md": "tutorial"` and `"docs/documentation.md": "reference"`. Translations inherit their primary page's type. Leave `AGENTS.md` and `.agents/notes/` out of the manifest.

Projects that use a manifest must register every existing primary page in scope. When deleting or moving a page, update the manifest and incoming links in every language together. Each page needs exactly one H1. A tutorial needs an ordered list or multiple H2 headings. The checker recognizes these structures. Independent verification must establish whether the steps actually lead to the intended outcome.

The root `README.md` and `AGENTS.md`, `docs/README.md`, `docs/index.md`, `docs/AGENTS.md`, and their translations can all serve as entry points. Navigation links must reach every registered page and translation. A directory index under `docs/` named `README.md` or `index.md` must link to the other content pages in that directory and to indexes in immediate subdirectories in the same language. Self-links, language switchers, images, unused reference definitions, and isolated cycles cannot establish reachability. Projects without a manifest skip type, index, and reachability checks.

## Local reference checks

The [reference checker](../src/doc-references.mjs) exposes `checkReferences`. It reads the entry and instruction files at the repository root and under `.agents/notes/`, Markdown under `docs/`, proposed, implemented, and rejected notes, and their translations offline. It skips outgoing links in frozen archives and temporary evidence. The following rules apply even without a page manifest.

- Link to local targets relative to the current file. The checker verifies that files and directories exist and rejects absolute local paths, paths outside the repository, and symlinks along the route. Cite source files and symbols. The checker rejects source fragments such as `#L12-L20` and link labels that give a line number such as `app.mjs:12`.
- Use fragments for in-page navigation. Links to other pages may target headings or explicit anchors. For example, [native group operations](operations.en.md#orca-run) uses `<a id="orca-run"></a>`. Verify each translated fragment against the actual destination heading. Prefer the page in the reader's language when available and fall back to the primary page otherwise. A language switcher can link directly to other translations of the same page.
- The checker covers common inline links, reference definitions, images, and HTML links. Isolate examples with inline code or code fences. It makes no network requests for external addresses. Renderers interpret ordinary fragments on non-Markdown targets.

Use relative paths without line numbers for current files. Cite a tag or PR for project history. Pin external research to a full upstream revision so the reviewed source remains reproducible. DSH organization allowlists apply to its own publishing environment. Review external destinations under the publishing project’s policy.

[Regression tests](../test/doc-references.test.mjs) cover valid and invalid paths, anchors, language choices, and navigation. Reviewers still need to verify complex Markdown rendering, availability of external resources, translation accuracy, and ownership of facts.

## Document types and tiers

The [documentation standard](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/AGENTS.md) in DeepSeek Harness (DSH) uses document type to guide reading order and tier to establish ownership. A tutorial can cover several modules while each module's reference page owns the details of its interface.

| Reader intent | Page type | What to verify |
|---|---|---|
| Complete a task from a known starting point | Tutorial `tutorial` | State prerequisites and risks, order actions by dependency, and explain how to recognize success and recover from failure |
| Look up the current contract for a subject | Reference `reference` | Define the scope and organize defaults, boundaries, exceptions, and side effects by subject. An incident postmortem is also a reference. Its timeline connects the evidence |

Tiers distinguish standing instructions, architecture overviews, subsystem semantics, package contracts, procedures, and historical records. DSH also uses a [template selector](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/references/metadata-links-i18n.md) called `kind`. Verifiable facts such as file location, package manifests, and entry points determine the template.

| DSH document | How to choose a template |
|---|---|
| Package directories and contracts | Group indexes use `package-group`. Package contracts distinguish installable bundles `package-bundle`, registered libraries `package-library`, and services or plugins `package-reference` |
| Persistence history | A single change uses `persistence-change`, a comparison of adjacent releases uses `persistence-release`, and a complete historical format for a selected version uses `persistence-format` |
| Upgrade guides | `upgrade-guide` describes one breaking change that readers can observe and explains how to migrate |

These templates depend on the DSH repository layout and checks. This project's page manifest records only tutorials and references. Decision notes have their own states and format.
