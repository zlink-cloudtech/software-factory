---
name: architecture-diagram-style
description: Use when drawing, editing, exporting, or reviewing architecture diagrams at any level (overview, L0, L1, L2), including system relationship diagrams, UML sequence diagrams, UML domain models, business architecture grids, and domain architecture diagrams; when choosing node colours, line types, line colours, stereotype labels, or plugin notation; or when naming, numbering, or verifying exported diagram pages and PNGs, by default in draw.io.
license: MIT
metadata:
  organization: zlink-cloudtech
  author: Homqyy(Github)
  version: "0.1.0"
  homepage: https://github.com/zlink-cloudtech/dev-skills
  tags:
    - architecture
    - diagrams
    - drawio
    - uml
  draft: false
---

# Architecture Diagram Style

Visual conventions for architecture diagrams. Rules are stated as visual semantics; draw.io is the default tool and [assets/drawio-styles.md](assets/drawio-styles.md) has copyable style strings. Projects may override colour values, naming, and paths; keep the semantics.

## Diagram Types

| Diagram | Shows | Reference |
| --- | --- | --- |
| System relationship | Units, responsibilities, interactions, request paths | [references/system-relationship.md](references/system-relationship.md) |
| UML sequence | Key collaboration in time order | [references/uml-sequence.md](references/uml-sequence.md) |
| UML domain model | Objects and relations | [references/domain-model.md](references/domain-model.md) |
| Business architecture grid (L0) | Capabilities by value stream and layer | [references/business-grid.md](references/business-grid.md) |
| Domain architecture (L1) | Activities per subdomain and value stream, entities | [references/domain-architecture.md](references/domain-architecture.md) |

Match granularity to purpose; put implementation detail in L2.

## Files and Page Naming

- Store sources by level: overview at the knowledge-base root, L0 in the system directory, L1 in the subsystem directory; PNGs in that level's `images/`. One source file may hold several pages, one diagram per page. Track binaries the way the project requires (for example Git LFS).
- Keep source, PNG, and the project diagram index in sync. The index lists pages per source file; numbers restart in each file, so always cite file plus page. Location and format are project-defined; minimal row: source file, page, title, used in.
- Page name `NN Diagram name`; PNG `NN-Diagram-name.png` (spaces become `-`). `NN` is two digits; number and name match between page and file.
- Number pages from `01` within one source file, consecutively, in the order each diagram first appears in the text. Tab order inside the source file may differ; the checker only warns about it. Pages not referenced in the text and kept only for other documents (such as L2 copies) go last.
- A single-page source may use its title without a page number, including titles that start with a year. An explicitly numbered page still starts at `01` or the configured first number.
- After adding or removing pages or reordering sections, renumber consecutively: no kept history numbers, no gaps. Update page names, PNG names, text references, the diagram index, and copies in other repositories together.

## General Rules

- Use the project style reference diagram (chosen by the user) as the model for system relationship diagrams; apply these rules to new and existing diagrams.
- Light background. Rounded rectangles for systems, services, components, and resources. Node text size 11; line label size 10.
- Node text is the name only (service, repository, or resource name). No responsibilities, capability lists, ports, or versions; put those in text tables or L2. If an on-diagram note is needed, use a note shape in the plugin colour beside the node, linked by a dashed line without arrowhead. Draw plugins with the plugin notation, never inside the process node text.
- Unfilled dashed large frame for a system boundary. Titled swimlane for a group with defined members (platform resources, install deliverables, cross-cutting support). Several instances of one service may be drawn as two or three offset identical nodes (see the stacked-instances style).
- Same size and font for nodes of the same kind. Lay out by responsibility and interaction order. Prefer orthogonal lines with clear arrow direction; minimise bends and crossings. Line labels on a white background so they do not cover arrows or nodes.
- Never route a line through an unrelated node; use line jumps where a crossing between lines is unavoidable; keep at least 30 px horizontal and vertical spacing between separate nodes joined by lines, so a line's visible length is clearly longer than its arrowhead. Stacked-instance offsets and business-grid capability items follow their own spacing.
- Place branch labels in empty space beside the line, never on nodes or other lines.

## Node Colours (Ownership or Role)

| Role | Fill | Border |
| --- | --- | --- |
| Own subsystems (L0) or own components and resources (L1) | `#d5e8d4` | `#82b366` |
| Adjacent or peer systems and their management components | `#ffe6cc` | `#d79b00` |
| Plugins, extensions, and cross-cutting support | `#f5f5f5` | `#999999` |
| Callers and external services | `#ffffff` or none | `#000000` |

- At L1 the own colour marks only the subsystem being described; sibling subsystems of the same system use the adjacent colour by default and are named in the legend.
- Owner unknown: shared infrastructure not owned by any named system (event bus, notification service) uses the support colour; a named other system uses the adjacent colour; external third parties use the external colour.
- Extensions use the plugin colour; externally provided support facilities of the same kind still use the support colour.
- Red border `#FF3333` marks a risk or problem; the text must explain it.
- Dashed border on a single node: not implemented yet, may be introduced later. When every node is new, do not dash everything: state in the legend or text that the whole diagram is target design, and reserve dashed borders for nodes beyond the first phase. Optional or configuration-enabled capabilities use a note or condition label.
- Dashed group frames and system boundaries mean scope, not implementation state.

## Lines

- Solid: main flow. Dashed: association or relationship (configuration write, watch, configuration push, registration, installation, other dependencies). Arrow shows call, transfer, or dependency direction.
- One colour per main flow; line colour identifies the business path, node colour still identifies ownership. Default palette: `#82b366`, `#d79b00`, `#9673a6` for main flows, `#000000` for other flows and associations. Assign per project and record a legend.
- Label lines with a UML stereotype `«action/protocol/relation»` (in draw.io `<<...>>` also works), for example `«watch»`, `«REST API»`, `«gRPC»`. Put port, version, or other auxiliary information on a second line in a smaller font.

Numbering, branches, plugin notation, and storage nodes: [references/system-relationship.md](references/system-relationship.md).

## Export and Verification

1. Reload the diagram source (reopen the session if needed) before exporting; the editor preview can render misaligned.
2. Export every page to PNG.
3. Open and inspect every PNG. A preview screenshot never substitutes for the exported image.
4. Fix, re-export, re-inspect.

## Scripts

Run `archcheck drawio <file.drawio>... [--doc <md>] [--images <dir>] [--spec <json>]` from the architecture-design skill after export. The diagram-style skill uses architecture-design for its checker only. With `--doc`, pass all the sources for the document. PNG references in the export directories must match a supplied page. Pages from different sources in the same export directory need distinct PNG names. The checker checks reference order and unreferenced trailing pages separately for each source. For draft documents, run it with `--draft`: references to diagrams not drawn yet become warnings. Copy `assets/specs/drawio.json in architecture-design` to configure style warnings and naming. Inspect the exported PNGs to judge layout, readability, and meaning. See the supported Markdown subset in the architecture-design skill.

## Layout Loop

Every diagram runs a layout loop until it passes. Before each round and at wrap-up, run the diagram checker. Resolve every ERROR before starting the round and give the reviewer the findings.

1. A fresh, independent reviewer inspects the exported PNG and returns an issue list only, no edits: alignment, sizes, spacing, overlaps, wrapping, legend, colours and status drawing, line types, arrow directions, condition labels, legibility.
2. A fresh fixer, a different agent from the reviewer, accepts or rejects each issue with a reason, corrects the source, and re-exports.
3. Each round uses a new reviewer and a new fixer. Repeat until a review finds no issue requiring change.

Stop rule: escalate to the maintainer when three consecutive rounds still contain issues requiring change and their count does not decrease, or when any issue reopens. A rejected issue counts as resolved only if the next fresh reviewer does not raise it again; if it is raised again, the maintainer decides.

Without sub-agents, run a recorded "fallback review": re-read the exported PNG from scratch against the checklist and write the issue list before editing. Tell the maintainer it is a weaker self-review and that independent review is still outstanding.

## Diagram Checklist

- [ ] Ownership colours, line types, arrow directions, condition labels correct.
- [ ] Text legible; nodes and lines distinguishable; no overlaps; at least 30 px between separate nodes joined by lines (stacked offsets and grid items excepted).
- [ ] Legend present for line colours and statuses.
- [ ] Page name, PNG name, text reference, and diagram index agree. The script checks continuous numbering and matches pages to PNG references.
- [ ] Every PNG is exported after reload and inspected. The script checks export file existence and page mapping. Reviewers verify that the PNG is readable and review its visual content.

## Common Rationalizations

| Rationalization | Rule |
| --- | --- |
| "The preview looks fine; skip opening the PNG." | Inspect every exported PNG. |
| "I drew it; I can check the layout myself." | A fresh reviewer checks; a separate fixer edits. |
| "No sub-agents; skip the layout review." | Run the separate fallback pass; never skip. |
| "Adding the port to the node saves a table." | Names only on nodes; details in text or L2. |
| "Old page numbers keep links stable." | Renumber consecutively and update every reference. |
