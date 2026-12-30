---
name: architecture-l1
description: Use when writing, restructuring, or reviewing an L1 subsystem architecture document; when scoping a subsystem, selecting its base technology, researching reference implementations, or doing its domain analysis, domain model, technical architecture, component responsibilities, key flows, risks, or refactoring analysis; or when checking whether an L1 design is ready for review.
license: MIT
metadata:
  organization: zlink-cloudtech
  author: Homqyy(Github)
  version: "0.1.0"
  homepage: https://github.com/zlink-cloudtech/dev-skills
  tags:
    - architecture
    - l1
    - subsystem-design
    - domain-analysis
  draft: false
---

# Architecture L1

L1 describes one subsystem so it can be read on its own: its domain, components, objects, and key flows. This skill gives the step order, each step's inputs, outputs, and gate, the rules distilled from past corrections, and the template.

**Prerequisites.** Load the architecture-design skill (levels, front matter, analysis order, evidence, step loop). Load the architecture-diagram-style skill before drawing.

## Steps

Every step runs the step loop from architecture-design: draft, fresh reviewer issue list, separate fixer, repeat until no issue requires change, report, maintainer confirmation. The gate below is the loop exit condition plus that confirmation. The maintainer's view overrides agent inference. Update risks in every step; loop back when a later step contradicts an earlier one.

| Step | Input | Output | Gate |
| --- | --- | --- | --- |
| 0. Scope | L0 subsystem split, maintainer view | Responsibility boundary, deployment cardinality, owner of cross-instance responsibilities, first-phase scope, Terms, Design Constraints (those that depend on the technical design are refined in step 4) | Maintainer confirms; L0 updated to match. With no L0, the maintainer confirms the assumed parent L0 as a working assumption, which passes the gate; only "sync with L0" stays under Confirmations needed |
| 1. Selection | Requirements, current implementation, candidates | Technology selection document next to the L1 ([assets/selection-template.md](assets/selection-template.md)) | Maintainer confirms the selection |
| 2. Research | Selected component plus at least two peer reference projects | Per project: stages, entities, components, contracts, peculiarities, with version and source (never from memory) | Evidence traceable to a fixed version or commit. Unverifiable items go in Limitations and pending review. Normal mode: the gate passes only when they are resolved or the maintainer explicitly accepts them. Draft mode: also list them under Confirmations needed |
| 3. Domain analysis | L0 capability cells for this layer, research | Domain architecture diagram, subdomain table, domain model diagram, aggregate table | Value streams match L0 (or the confirmed assumed parent L0); subdomains cover every role, including the configuration publisher (admin); no deployment units in the model |
| 4. Technical architecture | Activities, aggregates, deployment cardinality | Overall architecture diagram, domain-object-to-implementation mapping, internal collaboration diagram of the mature component, refined Design Constraints | Every aggregate has a carrier component; every component traces to a domain activity |
| 5. Component responsibilities | Technical architecture, aggregates | Table: responsibility, data, contract, delivery boundary | Gap between off-the-shelf and target boundary stated (not applicable when no off-the-shelf component is selected, built in-house; pending only in draft mode before selection is confirmed) |
| 6. Key flows | Scenario list | One sequence diagram per scenario with preconditions, failure semantics, runtime constraints | Covers publish and drain, main path and failure, and key scenarios of the selected component (not applicable when no off-the-shelf component is selected, built in-house; pending only in draft mode before selection is confirmed) |
| 7. Risks and refactoring | Prior conclusions, fixed code baseline | Risks and measures, refactoring analysis | Compatibility risks covered; every existing implementation has a target owner |
| 8. Wrap-up | All artefacts | Diagram sources, PNGs, text, diagram index | Completion check passes |

## Rules

- Normal mode: until the selection is confirmed, write only the selection document; no technical architecture. Draft mode: draft technical architecture and later steps only when the user explicitly asks for a full draft; mark them "pending selection confirmation", use logical components (no product picked), and list the selection gate under Confirmations needed.
- Never fill selection comparisons or reference tables from memory; verify against source, and mark anything unverified as unverified.
- Confirm deployment cardinality (per cluster, per environment, global) and the owning level of cross-instance responsibilities in step 0, and sync L0.
- No parent L0 and the user scoped the work to L1 only: do not write an L0. Record the assumed system responsibilities, layers, and value-stream axis in the L1 opening and Design Constraints as "assumed parent L0", and recommend writing the L0. The maintainer confirms it as a working assumption, which satisfies the L0-alignment condition of the step 0 and step 3 gates; each step still runs its own loop and confirmation; only "sync with L0" stays under Confirmations needed until an L0 exists. In draft mode those gates stay open.
- No selected component: use logical components, omit the internal collaboration section, and list only existing implementations in `code_baseline` (or mark it pending).
- Test each candidate object with "does the system create, read, or update it?". Deployables, processes, and clusters are not domain objects; they belong in technical architecture.
- Domain analysis takes the L0 capability cells for this layer as input and outputs activities, entities, and aggregates; never just a list of objects.
- The selected component does not set the domain boundary. Draw the domain for the whole subsystem first, then map components onto it.
- Compare at least three reference implementations (the selected one plus two peers), abstract the commonality, ignore each one's peculiarities; record evidence, version, and insight per project and put differences in text.
- When a mature component is selected, add an internal collaboration diagram of its modules at a fixed commit to test the aggregate-to-component mapping, and link the commit.
- Domain, key-flow, and drawing rules: [references/domain-analysis.md](references/domain-analysis.md), [references/key-flows.md](references/key-flows.md), and the architecture-diagram-style skill.

## Section Rules

Copy [assets/l1-template.md](assets/l1-template.md). Titles and order are fixed; drop optional sections without content. Optional subsections in the template: Layered View, Internal Collaboration (mature component only), and Confirmations Needed under Risks and Measures. Title: "<Subsystem> Subsystem Architecture (L1)". The template ends with an optional `## Appendix A: <title>` after all main sections, including Refactoring Analysis when present.

- **System responsibilities**: what this layer does and does not do, division of work with layers above and below, owner of cross-instance responsibilities; link the L0 subsystem split. Boundaries between subsystems are defined in L0; L1 links to them.
- **Domain analysis**: include the reference-projects, subdomain, and aggregate tables, with an image for both the domain architecture and the domain model.
- **Terms** (optional): terms that are custom or project-specific, with the domain object each maps to; link general terms to the glossary.
- **Design constraints**: typically cover deployment cardinality and scope, division of work across layers, trust and metadata, protection policy, and configuration publishing; keep only those that apply.
- **Layered view** (optional): only if the subsystem has real internal layers.
- **Overall architecture** (required): system relationship diagram. To show traffic end to end, include key nodes of other systems on the path (entry, egress, final upstream) coloured by their owner, at node granularity only; skip intermediate hops; do not expand their internals.
- **Component responsibilities**: include the domain-to-component mapping and component-responsibilities tables. Derive responsibilities from domain activities, aggregate boundaries, and data ownership. For a mature component, state which domain responsibilities and data it takes on and how its off-the-shelf boundary differs from the target. For runtime state a component computes itself and does not persist, state how it recovers after loss. Link code structure via the fixed baseline.
- **Key flows**: supplement the overall architecture; one diagram per flow plus preconditions, failure semantics, runtime constraints.
- **Risks and measures** (optional) and **refactoring analysis** (optional, last): per architecture-design.

## Scripts

Run `archcheck l1 <md> [--spec <json>] [--partial]` from the architecture-design skill with its general document checker. During step reviews use `--partial` to check the headings and scenario phases already present. At wrap-up check required tables and image references via `require_table` (columns and minimum named rows) and `require_image` in `assets/specs/l1.json`, plus first-phase coverage and image reuse. `scenario_table_roles` identifies the scenario and phase columns by header, independent of their order. Resolve every ERROR before review and share the output. Reviewers judge evidence, scenario meaning and contract semantics. See the supported Markdown subset in architecture-design.

## L1 Completion Check

Run the generic check in architecture-design first. The L1 script checks the outline.

- [ ] Appendices, when present, follow all main sections and contain reference material (script checks heading format and placement).
- [ ] Domain architecture, domain model, and overall architecture each have an image reference, as does Internal Collaboration when present (script).
- [ ] The reference-projects, subdomain, aggregate, mapping, component-responsibilities, scenario, and error-semantics tables use the template headers and have at least one named data row each (script).

- [ ] Deployment cardinality and cross-instance responsibilities match L0 and L0 is updated, or, with no L0, the assumed parent L0 is confirmed as a working assumption and "sync with L0" is listed under Confirmations needed.
- [ ] Domain architecture horizontal axis matches the L0 (or confirmed assumed parent L0) value streams; stages not owned by this layer are annotated under the header.
- [ ] Subdomains cover every role in the subsystem, including the configuration publisher (admin), not only the selected component.
- [ ] From the entry, solid lines reach every terminal state; branches carry conditions.
- [ ] Entities are square-cornered rectangles at the bottom, with all operation labels.
- [ ] No deployment unit, process, or cluster in the domain model.
- [ ] Every aggregate has a carrier component; every component traces to a domain activity.
- [ ] Every key flow has a sequence diagram, and every scenario has an inclusion phase. At wrap-up there are enough illustrated scenario subsections for all first-phase rows, and their images are distinct across subsections (script).
- [ ] Cross-layer actions name initiator, receiver, data, and effective condition.
- [ ] Reference projects and the selected component (if any) cite a fixed version or commit; nothing filled from memory, unverified entries marked.
- [ ] Diagram spacing is sufficient, lines do not cross unrelated nodes, every PNG inspected.
- [ ] Diagram sources, PNGs, text references, and diagram index in sync; page numbers continuous.

## Common Rationalizations

| Rationalization | Rule |
| --- | --- |
| "Selection is nearly settled; start the architecture." | Normal mode: no technical architecture before confirmation. Draft mode only on explicit request, marked pending selection confirmation with logical components. |
| "I know these projects; fill the table from memory." | Verify against source; mark unverified entries as unverified. |
| "One reference project is enough." | Three implementations, each at a fixed version. |
| "The component's model is the domain model." | Domain first for the whole subsystem, then map components. |
| "Steps 3 to 5 are linked; do them together." | One step per loop, each with its own gate and confirmation. |
| "Deployment scope changed, but L0 can wait." | Loop back: update L0 and re-confirm before continuing. |

General counters (self-review, skipping reports, no sub-agents): the review-loop reference of the architecture-design skill.
