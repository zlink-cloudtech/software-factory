---
level: L0
version: "1.0"
created_at: YYYY-MM-DD
author: <author>
updated_at: YYYY-MM-DD
maintainer: TBD
code_baseline:
  <repository>: <branch>@<commit-sha>
---

# <System> System Architecture (L0)

<Use **Status: Draft** on its own line for a provisional document.>

<One paragraph: what the system carries, its peers, and that this document derives the technical architecture from the business architecture. Link to the overview and to subsystem L1 documents.>

## System Responsibilities

<Position and responsibility boundary. The system is divided into the following layers:>

| Layer | Subsystem | Faces | Responsibility | Typical capabilities | Reference projects |
| --- | --- | --- | --- | --- | --- |
| <layer> | <subsystem> | <governed object> | <responsibility> | <capabilities> | <project @ version> |

## Terms

| Term | Meaning | Relation to domain objects |
| --- | --- | --- |
| <term> | <meaning> | <which object it lands in, or "not an object"> |

## Design Constraints

1. **<Constraint as a rule>.** <Mechanism and consequence.>
2. **<Constraint as a rule>.** <Mechanism and consequence.>

## System Composition

### Domain Analysis

<Grid of horizontal value streams by vertical domain layers; feeds the technical architecture.>

#### Business Architecture

<Diagram source: <system>-architecture.drawio. Page numbers follow first appearance in this document; renumber if sections change.>

![<System> business architecture](images/01-<System>-business-architecture.png)

| Value stream | Concern |
| --- | --- |
| <value stream> | <concern> |

**Early termination.** <Which stages can end a request; optionally, which stages still run for terminated requests.>

<Layers and shared foundation scope. Operations row. Meaning of the three statuses.>

Split notes:

- **<Capability boundary>.** <Boundary, misplacement, or current state.>

**Configuration capabilities.** <Refined in subsystem L1 documents; current state.>

**Operations management.** <Shared operational needs only; current state.>

### Technical Architecture

<How the layers map to subsystems, and which carrier holds the shared-foundation capabilities (for example a shared support swimlane). The diagram shows the target: dashed nodes are not implemented yet; red borders mark misplaced or problem nodes, each explained here. The current-state diagram lives in Refactoring Analysis.>

![<System> technical architecture](images/02-<System>-technical-architecture.png)

### Subsystem Split

<Based on the technical architecture diagram.>

| Subsystem | Domain layer | Responsibility and configuration boundary | Cross-boundary relations in the diagram | L1 |
| --- | --- | --- | --- | --- |
| <subsystem> | <layer> | <responsibility; owned configuration> | <initiator -> receiver: data; contract> | [<subsystem>](<subsystem>/README.md), or <subsystem> (L1 pending) until the L1 exists |

<Shared foundation and operations management as logical responsibilities.>

## Risks and Measures

| Risk | Current state and impact | Measure (proposed / implemented) |
| --- | --- | --- |
| <risk, including compatibility> | <state> | <measure> |

### Limitations and Pending Review

<Conditional. Keep this subsection for pending or unverified items, an unwritten L1, or a draft. Otherwise omit it.>

- <Item not yet verified and what evidence would confirm it.>
- <Subsystem> L1 pending: <reason or plan>.

### Confirmations Needed

<Include in draft mode. List decisions still needed, or state that none are pending.>

- <Deferred decision and the design it affects.>

## Refactoring Analysis

<Optional; delete this section if empty.>

<Baseline: target paths and boundaries above, compared with the fixed code baseline.>

### Current Implementation Reference

![<System> current relationships](images/03-<System>-current-relationships.png)

<After any diagram change, update the diagram index: source file, page, title, used in.>

### Gaps and Refactoring Direction

| Current implementation | Verified capability (fixed commit) | Target owner and migration direction |
| --- | --- | --- |
| <repository / component> | | |

## Appendix A: <title>

<Optional. Include reference material such as raw evidence or current-implementation detail. Place all appendices after the main sections.>
