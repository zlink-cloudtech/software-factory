# Levels and Boundaries

## Level Content

| Level | Content | Location (default) |
| --- | --- | --- |
| Overview | Member systems, relations between systems, document entry points, unified decisions. Unnumbered | Knowledge-base root `README.md` |
| Runtime topology (optional) | Actual deployment: environments, sites, clusters, entry domains, data-plane topology. Independent of business layering | Its own directory `README.md` |
| L0 | System responsibilities, terms, design constraints, domain analysis, technical architecture, subsystem split (boundaries and relations), risks and measures, refactoring analysis (optional) | System directory `README.md` |
| L1 | Subsystem responsibilities, terms, design constraints, domain analysis, technical architecture, component split (boundaries and relations), key flows, risks and measures, refactoring analysis (optional) | Subsystem directory `README.md` |
| L2 | Runtime form, module responsibilities, key data structures and interfaces, implementation, configuration, limitations | The repository's own architecture document |

Projects may change locations; keep the level split.

## Overview

The overview is unnumbered and is not the L0 of any system. It covers the whole family of systems:

- Member systems, each with a one-line responsibility and a link to its L0.
- Relations between systems: boundaries, shared entries, dependencies, and the contracts between them, with a system relationship diagram.
- Document entry points: L0 documents, shared topics, the glossary, the diagram index, the optional runtime topology document.
- Cross-system decisions that apply to several systems (records or links to them).
- Repository and system catalogue: every repository, the system it belongs to, and its pinned baseline (branch or version at commit). Documents' `code_baseline` entries refer to this catalogue.

Keep system-internal content out of the overview; put it in the system L0. The overview has no fixed template; it uses the same writing, evidence, and review rules as the other levels, and its diagrams follow the architecture-diagram-style skill.

## Boundary Ownership

- Relations between systems: defined in the overview.
- Boundaries and collaboration between subsystems of one system: defined in that system's L0.
- L1 treats its subsystem as the subject and links to L0 when it needs the surrounding picture.
- L2 follows these conventions and the repository's own collaboration rules.

## Appendices at L0, L1, and L2

Use `## Appendix A: <title>` or `## Appendix 1: <title>` after all main sections, including Refactoring Analysis if present. Appendices hold reference material, including current-implementation detail, evidence, and long lists. Keep normative constraints, decisions, and responsibilities in the main sections. Subheadings within an appendix may use any titles.

## L2 Scope

Run `archcheck doc --level L2 <md>` when the repository rules allow an L2 document without YAML front matter.

No fixed L2 template. Cover only what the repository needs:

- Runtime form: processes, deployables, how it starts and scales.
- Module responsibilities and their dependencies.
- Key data structures and interfaces, with contracts.
- Implementation notes that explain non-obvious behaviour.
- Configuration and its effect; known limitations.

Link back up to the L1 that owns the component. Draw L2 diagrams with the architecture-diagram-style skill; a page that only serves another document (such as an L2 copy of an L1 diagram) goes last in its source file.

## Section Ownership Quick Map

| Question | Level |
| --- | --- |
| Which systems exist and how they relate | Overview |
| What a system must do, per layer | L0 business architecture |
| Which subsystems carry which capabilities | L0 technical architecture and subsystem split |
| How one subsystem processes a request, its objects and flows | L1 |
| Which module, struct, or config key implements it | L2 |
| Where it is deployed in production | Runtime topology |
