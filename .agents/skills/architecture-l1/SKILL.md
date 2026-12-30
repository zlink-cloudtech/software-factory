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

**Prerequisites.** Load the architecture-design skill (levels, front matter, analysis order, evidence, chapter loop). Load the architecture-diagram-style skill before drawing.

## Steps

Run the architecture-design chapter loop for every step. The main agent designs the output, a new independent review subagent checks it against the criteria below, and a separate new repair subagent handles findings. Repeat with fresh subagents until review passes, then continue. Update risks and reopen earlier chapters when later evidence changes their conclusions.

| Step | Input | Output | Review criteria |
| --- | --- | --- | --- |
| 0. Scope | L0 subsystem split, maintainer view | Responsibility boundary, deployment cardinality, owner of cross-instance responsibilities, first-phase scope, Terms, Design Constraints (those that depend on the technical design are refined in step 4) | Scope and cross-instance responsibilities match L0 or the documented working assumptions. Reopen L0 when its scope changes. With no L0, record "sync with L0" under Confirmations needed |
| 1. Selection | Requirements, current implementation, candidates | Technology selection document next to the L1 ([assets/selection-template.md](assets/selection-template.md)) | Comparison is backed by source evidence, the decision and rationale are recorded, and any unresolved owner decision is identified |
| 2. Research | Selected component plus at least two peer reference projects | Per project: stages, entities, components, contracts, peculiarities, with version and source (never from memory) | Evidence is traceable to a fixed version or commit. Unverifiable items go in Limitations and pending review. Keep findings open where the evidence is material to a conclusion. |
| 3. Domain analysis | L0 capability cells for this layer, research | Domain architecture diagram, subdomain table, domain model diagram, aggregate table | Value streams match L0 (or the documented assumed parent L0); subdomains cover every role, including the configuration publisher (admin); no deployment units in the model |
| 4. Technical architecture | Activities, aggregates, deployment cardinality | Overall architecture diagram, domain-object-to-implementation mapping, internal collaboration diagram of the mature component, refined Design Constraints | Every aggregate has a carrier component; every component traces to a domain activity |
| 5. Component responsibilities | Technical architecture, aggregates | Table: responsibility, data, contract, delivery boundary | Gap between off-the-shelf and target boundary stated (not applicable when no off-the-shelf component is selected, built in-house; pending in a draft while the selection decision is open) |
| 6. Key flows | Scenario list | One sequence diagram per scenario with preconditions, failure semantics, runtime constraints | Covers publish and drain, main path and failure, and key scenarios of the selected component (not applicable when no off-the-shelf component is selected, built in-house; pending in a draft while the selection decision is open) |
| 7. Risks and refactoring | Prior conclusions, fixed code baseline | Risks and measures, refactoring analysis | Compatibility risks covered; every existing implementation has a target owner |
| 8. Wrap-up | All artefacts | Diagram sources, PNGs, text, diagram index | Completion check passes |

## Rules

- Reuse a settled technology selection. When an owner decision is still needed, keep the dependent technical design pending. For a full provisional draft requested by the user, use logical components, mark the dependent design as pending selection, and record the decision under Confirmations needed.
- Never fill selection comparisons or reference tables from memory; verify against source, and mark anything unverified as unverified.
- Establish deployment cardinality (per cluster, per environment, global) and the owning level of cross-instance responsibilities in step 0. Reopen affected L0 chapters when the scope changes.
- No parent L0 and the user scoped the work to L1 only: do not write an L0. Record the assumed system responsibilities, layers, and value-stream axis in the L1 opening and Design Constraints as "assumed parent L0", and recommend writing the L0. Use the documented assumptions as inputs to steps 0 and 3, and keep "sync with L0" under Confirmations needed until an L0 exists.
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

- [ ] Deployment cardinality and cross-instance responsibilities match L0 and L0 is updated, or, with no L0, the assumed parent L0 is documented as a working assumption and "sync with L0" is listed under Confirmations needed.
- [ ] Domain architecture horizontal axis matches the L0 (or documented assumed parent L0) value streams; stages not owned by this layer are annotated under the header.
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
| "Selection is nearly settled; start the architecture." | Keep design that depends on an unresolved selection pending. A requested full draft uses logical components. |
| "I know these projects; fill the table from memory." | Verify against source; mark unverified entries as unverified. |
| "One reference project is enough." | Three implementations, each at a fixed version. |
| "The component's model is the domain model." | Domain first for the whole subsystem, then map components. |
| "Steps 3 to 5 are linked; do them together." | Each step runs its own chapter loop. |
| "Deployment scope changed, but L0 can wait." | Reopen the affected L0 chapter, then review and update its dependents. |

See the architecture-design review loop for agent handoffs and blocked reviews.
