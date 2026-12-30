---
name: architecture-design
description: Use when writing, restructuring, reviewing, or extending layered architecture documentation (system overview, L0 system, L1 subsystem, or L2 repository architecture); when deciding which level a fact, section, or diagram belongs to; when starting domain analysis, technical architecture, subsystem or component split, risk, or refactoring analysis within an architecture document; or when the user asks how architecture documents should be evidenced, reviewed, or checked for completion.
license: MIT
metadata:
  organization: zlink-cloudtech
  author: Homqyy(Github)
  version: "0.1.0"
  homepage: https://github.com/zlink-cloudtech/dev-skills
  tags:
    - architecture
    - documentation
    - design-review
    - layered-architecture
  draft: false
---

# Architecture Design

Entry point for a layered architecture knowledge base. It defines the levels, shared front matter, analysis order, evidence rules, review loop, and generic completion check. Level-specific structure and diagram style live in sibling skills.

## Core Principle: Step by Step, Loop Until Clean

Refine architecture progressively; never generate it in one shot. For every step at every level:

1. Draft the step output.
2. A fresh, independent reviewer agent returns an issue list only, no edits.
3. A separate analyst/fixer agent accepts or rejects each issue with a reason, commissions fact research when needed, then edits.
4. A new fresh reviewer reviews again; repeat until no issue requires change.
5. Report to the maintainer and get confirmation. Only then start the next step.

- Owner-level questions (status, scope, naming, optional items) go to the maintainer; agents do not decide them.
- Fresh agents every round; reviewer and fixer are always different agents.
- Stop rule: escalate to the maintainer after three consecutive rounds where issues requiring change remain and do not decrease, or as soon as any issue reopens. A rejected issue is resolved only if the next fresh reviewer does not raise it again.
- Loop back: when a later step reveals a problem in an earlier conclusion, update that step (and the parent level, for example L0 when L1 changes deployment scope), re-review, re-confirm, then continue.
- Without sub-agents: run a recorded "fallback review" pass per step against its gate and checks; it is a weaker self-review, never presented as independent, and the report says independent review is outstanding.
- Draft mode (user explicitly asks for a skeleton or batch draft without live confirmation): still go step by step with the loop, mark the document with `**Status: Draft**` on its own line under the title, never claim confirmations, list gate questions under "Confirmations needed", keep unverified facts (including fictional or unpinned `code_baseline`) in "Limitations and pending review", leave gates open.

Full loop, roles, fallback, draft mode, and rationalization counters: [references/review-loop.md](references/review-loop.md).

## Routing

Read this skill first; the sibling skills assume its rules.

| Task | Also load |
| --- | --- |
| Overview document | This skill; Overview section in [references/levels.md](references/levels.md#overview) |
| L0 system document, business architecture grid | architecture-l0 skill |
| L1 subsystem document | architecture-l1 skill |
| L1 requested, no L0 exists | architecture-l1 skill; do not write the L0. Record an "assumed parent L0" in the L1 for the maintainer to confirm as a working assumption; list only (normal mode) "sync with L0" under Confirmations needed; recommend writing the L0 |
| Any diagram at any level, including L2 | architecture-diagram-style skill |
| L2 repository document | Scope in [references/levels.md](references/levels.md); diagrams via architecture-diagram-style |

## Levels

| Level | Scope | Location (default) |
| --- | --- | --- |
| Overview (unnumbered) | The whole family of systems: member systems, relations between systems, document entry points, cross-system decisions. Not the L0 of any system | Knowledge-base root `README.md` |
| L0 | One system | System directory `README.md` |
| L1 | One subsystem | Subsystem directory `README.md` |
| L2 | One repository | The repository's own architecture document |

Section lists, ownership of boundaries, and the optional runtime topology document: [references/levels.md](references/levels.md).

## Writing Rules

- Read at the level the current question needs, then verify against code.
- Make L1 readable on its own: include the components, objects, and flows needed to understand the subsystem. Push implementation detail to L2 and link down.
- Put cross-system content in the overview or shared topics, and cross-subsystem content in the system L0. Keep each fact in the one best place and link to it elsewhere.
- Add sections only when they have substance; delete duplicate descriptions and empty sections.
- Use names from the project glossary. On first mention of a component, give its actual service or repository name. Maintain abbreviations and domain concepts in the glossary.
- Pair diagrams with text. Diagrams show composition, boundaries, topology, object relations, interactions, and key flows. Text explains responsibilities, the constraints behind relations, success and failure semantics, and necessary limits. Use tables for component responsibilities, data mappings, and interface contracts.
- Write facts, constraints, and verifiable conditions, concisely. Make constraints specific enough to guide implementation. Distinguish current capability, deployment conditions, and approved target design.
- Keep terms and domain objects apart. Terms describe traffic categories, capabilities, or layers; domain objects are data the system holds and manages. A menu label or type value is not a domain object; state which object it lands in.

## Appendices

L0, L1, and L2 documents may end with `## Appendix A: <title>` or `## Appendix 1: <title>`. Place every appendix after the main sections. Refactoring Analysis, when present, ends the main sections. Use appendices for reference material such as current-implementation detail, raw evidence, or long lists. Keep constraints, decisions, and responsibilities in the main sections. Appendix subheadings are free. Set `appendix_pattern` in a locale-specific structure spec to change the heading format. If the pattern has no inferable initial literal, set `appendix_prefix` to the literal that identifies malformed appendix headings. `appendix_level` defaults to `2`. Links and images in appendices receive the normal `doc` checks.

## Front Matter

L0 and L1 documents start with YAML front matter. Follow the repository’s L2 rules. When those rules allow a document without front matter, run `archcheck doc --level L2 <md>`. An explicit `--level L0`, `--level L1`, or `--level L2` overrides the declared level. These are defaults; a project may rename fields or change the date format.

```yaml
---
level: L1                 # L0 | L1 | L2
version: "1.0"            # document version, not software version
created_at: YYYY-MM-DD
author: <author>          # take from the existing document or creation record
updated_at: YYYY-MM-DD
maintainer: TBD           # keep TBD until someone is assigned
code_baseline:
  <repository>: <branch-or-version>@<commit-sha>
---
```

Quote any `code_baseline` key that contains `:`, such as `"https://example.org/team/repository"`.

## Analysis Order (L0 and L1)

Work through these steps in order; each step takes the previous conclusions as input. Section titles and order follow the level template.

1. **Domain analysis.** Define the governed objects, capability scope, and relations inside the domain. L0 produces the business architecture. L1 starts from its L0 capability scope, refines the request value streams horizontally, splits subdomains that carry activities and data vertically, and identifies asynchronous activities, core entities, and lifecycle constraints.
2. **Technical architecture.** Derive the technical structure from domain activities, data ownership, and aggregate boundaries. Map it to planned or selected components. Show main units, request paths, and external dependencies in a system relationship diagram.
3. **Subsystem or component split.** Recheck boundaries against the technical architecture and domain model. State responsibilities, owned configuration and data, delivery boundary, and call contracts. L0 writes this in "Subsystem split", L1 in "Component responsibilities".

At any step, update "Risks and measures" when a new risk appears, an existing risk is confirmed resolved, or new evidence changes its impact or mitigation.

After the target architecture is complete, run the refactoring analysis against the fixed code baseline, current configuration, and verifiable runtime evidence: give every existing implementation a target owner, a gap, and a migration direction. When present, refactoring analysis is the last main section and holds any needed reference to the current implementation.

## Risks and Measures

- Record identified risks, measures, and items pending review. Distinguish implemented measures from proposed ones.
- Cover compatibility risks: mutual exclusion or overriding between plugins or configurations, component and protocol version compatibility, and coexistence of old and new capabilities during migration. State whether code enforces each guarantee or only a configuration convention does.

## Evidence

Evidence and evolution rules (fixed baseline, fact vs approved target vs proposed, maintainer confirmation, pending items, scope before writing): [references/evidence-and-evolution.md](references/evidence-and-evolution.md). The maintainer's view overrides agent inference.

## Scripts

Run `./scripts/archcheck.mjs doc <md>... [--level L0|L1|L2] [--spec <json>] [--strict] [--draft] [--json]` from this skill, or run it by path from the project directory. It requires Node.js 18.3 or later and uses only built-in modules. The `doc` command checks metadata, local links and images, pending-confirmation headings, and template leftovers. Use the `l0` and `l1` commands for level structure and `drawio` for diagram checks. The default specs live in `assets/specs/`.

Use `--strict` to make placeholders and TODO errors. Use `--draft` to warn about missing local images, Markdown files and directory targets; other missing files still fail. `--json` emits findings, counts, and exit status in JSON. Run the applicable commands before each review round and at wrap-up. Fix every ERROR before review and give the reviewer the output, including warnings. Reviewers still judge facts, design and visual quality.

Supported Markdown includes ATX and Setext headings, pipe tables within sections, fenced and indented code in plain text and single-level lists or blockquotes, inline and reference links and images (including Markdown thumbnails), HTML comments, and common inline HTML tags. Raw HTML blocks with Markdown, HTML thumbnails, footnotes, and nested blockquotes are outside this subset. Recognised unsupported constructs produce `unsupported-markdown` warnings for manual review. Links, images, reference labels, inline code spans, and headings (including Setext titles) must each fit on one line. Use plain-text reference labels and link destinations without bare spaces or parentheses. Use angle brackets or percent encoding for those characters. The `code_baseline` field uses a block mapping, or `pending` when unavailable. Link syntax inside HTML attribute values is outside the subset. Anchors include headings in single-level lists and blockquotes. Level outlines use top-level document headings. Reference definitions start a block. Lines that continue a paragraph remain literal.

## Completion Check

Run this generic check, then the level checklist in architecture-l0 or architecture-l1.

- [ ] Architecture facts, key constraints, terminology, text-diagram consistency, and code baseline verified. Metadata format is checked by script; verify the evidence manually.
- [ ] Diagrams checked for ownership colours, line types, arrow directions, condition labels, and layout; text is legible and nodes and lines are distinguishable (see architecture-diagram-style).
- [ ] Diagram sources, exported PNGs, text, and the diagram index are in sync; relative links and anchors resolve (script); verify index entries and pending issues manually.

## Common Rationalizations

| Rationalization | Rule |
| --- | --- |
| "The draft looks complete; skip review." | Every step runs at least one fresh review round. |
| "I can review my own edit." | Reviewer and fixer are different, fresh agents. |
| "The maintainer is busy; I will decide." | Owner-level questions wait for the maintainer. |
| "Do all steps at once to save time." | One step per loop; the next starts after confirmation. |
| "It's only a draft; generate it in one shot." | Draft mode still runs every step in order; gates stay open and are listed. |

Full table: [references/review-loop.md](references/review-loop.md#common-rationalizations).

## Common Mistakes

| Mistake | Fix |
| --- | --- |
| Writing the same fact in L0 and L1 | Keep it at its owning level; link from the other |
| Evidence tags on every paragraph | State verified facts directly; collect unverified items at the end |
| Guessing design intent the code does not show | Ask the maintainer before writing it as authoritative |
| Starting technical architecture before domain analysis is settled | Follow the analysis order; each step consumes the previous one |
| Refactoring analysis mixed into target sections | Finish the target first; put refactoring last |