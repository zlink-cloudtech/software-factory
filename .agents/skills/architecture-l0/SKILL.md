---
name: architecture-l0
description: Use when writing, restructuring, or reviewing an L0 system-level architecture document for one system; when building or reviewing a business architecture grid of value streams by domain layers; when placing, naming, or status-marking business capabilities; or when writing the system-level technical architecture or the subsystem split of one system.
license: MIT
metadata:
  organization: zlink-cloudtech
  author: Homqyy(Github)
  version: "0.1.0"
  homepage: https://github.com/zlink-cloudtech/dev-skills
  tags:
    - architecture
    - l0
    - business-architecture
    - system-design
  draft: false
---

# Architecture L0

L0 describes one system: what it must do per layer (business architecture), which subsystems carry it (technical architecture), and how the subsystems divide responsibility (subsystem split).

**Prerequisites.** Load the architecture-design skill for levels, front matter, analysis order, evidence rules, and the review loop. Load the architecture-diagram-style skill before drawing.

## Document Structure

Copy [assets/l0-template.md](assets/l0-template.md) to the system directory `README.md`. Section titles and order are fixed; drop optional sections that have no content. Front matter uses the shared format with `level: L0`. The outline identifies the conditional and optional sections; the template also has optional subsections (Confirmations Needed under Risks and Measures; Current Implementation Reference and Gaps and Refactoring Direction under Refactoring Analysis). Include Limitations and Pending Review when there are pending or unverified items, when an L1 is pending, or while the document is a draft. Omit the subsection when none of those conditions applies.

```
# <System> System Architecture (L0)
## System Responsibilities
## Terms
## Design Constraints
## System Composition
### Domain Analysis
#### Business Architecture
### Technical Architecture
### Subsystem Split
## Risks and Measures
### Limitations and Pending Review (conditional)
## Refactoring Analysis        (optional, last main section)
## Appendix A: <title>         (optional, after all main sections)
```

## Section Rules

- **System responsibilities.** State the system's position and responsibility boundary, and the layers it is divided into, each with what it faces and its typical capabilities. Link to the overview for relations with other systems.
- **Terms.** Include the template table of custom or project-specific terms with their relation to domain objects. Link general terms to the glossary.
- **Design constraints.** Architecture constraints and preconditions specific enough to guide implementation, each as a bold one-line rule followed by its mechanism.
- **Business architecture.** Include the business architecture grid as an image. The layering feeds the technical architecture. Operations management belongs to this system. Configuration management is refined in subsystem L1 documents. Method: [references/business-architecture.md](references/business-architecture.md).
- **Technical architecture.** Include a system-level relationship diagram image showing which subsystems and shared support carry the business capabilities, the key request paths, and external dependencies. The diagram shows the target: not-yet-implemented nodes are dashed; misplaced or problem nodes have a red border explained in text; the current-state diagram lives in refactoring analysis. Name the carrier of shared-foundation capabilities (for example a shared support swimlane). Draw each subsystem as a single node; its internal components and flows belong in its L1.
- **Subsystem split.** Reference the technical architecture diagram. For each subsystem give its domain layer, responsibility and configuration boundary, relations with parties inside and outside the system, and the L1 link. An L1 not yet written appears as `<subsystem> (L1 pending)` without a link and is listed under Limitations and pending review; add the link once the L1 exists. For every cross-boundary relation state initiator, receiver, data exchanged, and the call contract required. Describe shared support and operations as logical responsibilities even if their component ownership and delivery form are still undecided.
- **Risks and measures.** Table of risk, current state and impact, and measure (mark proposed measures as proposed). Follow the compatibility-risk rule in architecture-design.
- **Refactoring analysis (optional).** Use when an existing implementation must migrate to the target. Take the target paths and boundaries as the baseline, compare with the fixed code baseline, and state what each layer must converge or add. Put current-implementation reference material (current relationship diagram, current component responsibilities, current flows) here, not in target sections.

## Workflow

Run the chapter loop from architecture-design for each step. The main agent designs the chapter, a new independent review subagent checks it, and a separate new repair subagent handles findings. Repeat with fresh subagents until review passes, then continue.

0. **Responsibilities and constraints**: system responsibilities, layers, terms, and design constraints. Review the layers against the established scope, including what each layer faces and its typical capabilities.
1. **Business architecture**: research, then content review loop, then layout review loop, then report. Details in [references/business-architecture.md](references/business-architecture.md#workflow).
2. **Technical architecture**: verify that every layer's capabilities, including the shared foundation, have a carrier and that the diagram shows the target.
3. **Subsystem split**: verify each subsystem's layer, boundary, and L1 link. For an unwritten L1, use `(L1 pending)` and list it under Limitations and pending review. Check each cross-boundary relation for its initiator, receiver, data, and contract.
4. **Risks and measures**: updated in every step; reviewed as its own loop at the end.
5. **Refactoring analysis** (optional): after the target chapters pass review. Check that every existing implementation has a target owner.
6. **Wrap-up**: run the completion checks; any failure loops back to the owning step; report to the maintainer.

If a later step or an L1 finding changes an earlier L0 conclusion, reopen the affected L0 chapter. Review the revised conclusion and repeat the loop for affected dependent chapters before continuing.

## Scripts

Run `archcheck l0 <md> [--spec <json>] [--partial]` from the architecture-design skill with its general document checker. During step reviews use `--partial` to check the headings already present. At wrap-up also check the required tables and image references. Configure them per section with `require_table` (columns and minimum named rows) and `require_image` in `assets/specs/l0.json`. The `require_section_if_marker` rule requires Limitations and Pending Review when the split table marks an L1 as pending. Resolve every ERROR before review and share the output. Reviewers judge capability placement, ownership and contract adequacy. See the supported Markdown subset in architecture-design.

## L0 Completion Check

Run the generic check in architecture-design first. The L0 script checks the outline.

- [ ] Appendices, when present, follow all main sections and contain reference material (script checks heading format and placement).
- [ ] Business Architecture and Technical Architecture each have an image reference (script).
- [ ] Terms, Business Architecture, Subsystem Split, and Risks and Measures use the template table headers and have at least one named row each (script).

- [ ] Value streams follow request order, each has a stated concern, early termination is explained in text, and names never reuse a layer name.
- [ ] Domain layers match System Responsibilities; a shared-foundation row holds only protocol-independent capabilities used by all layers.
- [ ] Operations management is a separate row with only shared operational needs; configuration-publishing capabilities are absent from the grid.
- [ ] Each capability appears once, uses business wording only, and sits in the cell where it takes effect, for the layer whose objects it acts on.
- [ ] Every capability has a status (existing, needs refactoring, target) grounded in the code baseline and any recorded owner decisions.
- [ ] Text has: value-stream concern table, early termination, shared-foundation scope, status meanings, and boundary notes for similar capabilities.
- [ ] Technical architecture shows the target with subsystems as whole nodes, names the shared-foundation carrier, and leaves the current state to refactoring analysis.
- [ ] Each subsystem lists layer, boundary, cross-boundary relations (initiator, receiver, data, contract), and its L1 link once the L1 exists; unwritten L1s show `(L1 pending)` and are listed under Limitations and pending review (scripts check the columns, local link targets, and presence of Limitations and Pending Review when the marker appears).
- [ ] Compatibility risks are covered; proposed measures are marked.

## Common Rationalizations

| Rationalization | Rule |
| --- | --- |
| "The grid is obvious; draw it in one go." | Research, content loop, layout loop, report, in that order. |
| "Status is clear from the code." | Use the evidence and recorded maintainer decisions. Raise unresolved status decisions that affect the design. |
| "Technical architecture and split are small; do them together." | Each runs its own chapter loop. |

See the architecture-design review loop for agent handoffs and blocked reviews.

## Common Mistakes

| Mistake | Fix |
| --- | --- |
| Placing a capability where it is implemented today | Place it where it takes effect; mark misplacement as needs refactoring |
| Plugin, table, or resource names as capability names | Business wording only; implementation location goes in text |
| Listing configuration publishing (supplier catalog, pricing rules) in the grid | Leave it to subsystem L1 documents |
| Drawing subsystem internals in the L0 diagram | One node per subsystem; detail in L1 |