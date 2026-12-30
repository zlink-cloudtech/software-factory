---
level: L1
version: "1.0"
created_at: YYYY-MM-DD
author: <author>
updated_at: YYYY-MM-DD
maintainer: TBD
code_baseline:
  <selected-component-repository>: <version>@<commit-sha>    # omit until a component is selected
  <current-implementation-repository>: <branch>@<commit-sha>  # or: pending
---

# <Subsystem> Subsystem Architecture (L1)

<Use **Status: Draft** on its own line for a provisional document.>

<One sentence: subsystem position, selected base, deployment cardinality. State that this describes the target architecture and its review state. Link the technology selection document.>

## System Responsibilities

<What this layer does and does not do. Division of work with layers above and below; which layer owns cross-instance responsibilities. Link the L0 subsystem split.>

## Terms

<Optional; delete this section if empty.>

| Term | Meaning |
| --- | --- |
| <subsystem-specific term> | <meaning; if it maps to a domain object, name the object> |

## Design Constraints

<Typical constraints below; keep only those that apply.>

1. **<Deployment cardinality and scope>.** <One instance per X; whether instances share state; failure blast radius.>
2. **<Division of work across layers>.** <Which choices the upper layer makes; what this layer receives and validates.>
3. **<Trust and metadata>.** <Trusted entry; metadata source and validation.>
4. **<Protection policy>.** <Fail open or closed; capacity protection; timeout budget.>
5. **<Configuration publishing>.** <Who publishes, where it is written, what marks it effective.>

## System Composition

### Domain Analysis

<Which L0 capabilities are reused; what upstream layers have already done.>

#### Reference Architectures and Commonality

| Reference project | Evidence relevant to this layer (with version) | Insight for the domain split |
| --- | --- | --- |
| <selected component> | | |
| <reference project 2> | | |
| <reference project 3> | | |

<Commonality across the projects; what is left to the technical mapping.>

#### Value Streams and Subdomains

<Diagram source: <subsystem>-architecture.drawio. Page numbers follow first appearance in this document; renumber if sections change. In draft mode, keep links for diagrams not yet drawn and list them under Confirmations needed.>

![<Subsystem> domain architecture](images/01-<Subsystem>-domain-architecture.png)

<How to read the diagram: solid lines, dashed lines, stages this layer does not own.>

| Subdomain (carrier) | L0 value streams | Activities and data boundary |
| --- | --- | --- |
| <subdomain / component> | <stage> | <activities; entities read and written> |

<Asynchronous activities: publishing, discovery, collection, event subscription.>

#### Domain Model and Aggregates

![<Subsystem> domain model](images/02-<Subsystem>-domain-model.png)

| Aggregate root | Data held and relations | Lifecycle and invariants |
| --- | --- | --- |
| <aggregate root> | <attributes, associations, multiplicity> | <publishing, constraints> |

### Technical Architecture

#### Layered View

<Optional; delete this section if the subsystem has no real internal layers. If you add a diagram here, renumber all pages in order of first appearance (it becomes 03 and later pages shift). The same applies when the conditional internal-collaboration page is added or removed.>

#### Overall Architecture

![<Subsystem> overall architecture](images/03-<Subsystem>-overall-architecture.png)

<Deployment topology and request path. Describe planned and mature components separately.>

#### Mapping Domain Objects to Components

<Map to the selected component, or to logical components when none is selected. The heading may name the selected component ("Mapping Domain Objects to <Selected Component>") or keep "Components".>

| Domain object | Technical implementation |
| --- | --- |
| <aggregate root> | <resource or module> |

#### <Selected Component> Internal Collaboration

<Only when a mature component is selected; otherwise delete this section and renumber later pages in order of first appearance.>

![<Component> internal collaboration](images/04-<Component>-internal-collaboration.png)

| Module (path at fixed commit) | Data consumed and maintained | Subdomain |
| --- | --- | --- |
| <module> | | |

### Component Responsibilities

<How aggregates map to components; gap between off-the-shelf and target boundaries.>

| Component | Responsibility and interaction contract |
| --- | --- |
| <component> | <responsibility, data held, contract, delivery boundary; recovery of non-persisted runtime state> |

## Key Flows

| Scenario | Source | Phase |
| --- | --- | --- |
| <scenario> | <official guide / system requirement> | <First phase, Validate per scope, or Not included (reason)> |

### <Scenario>

![<Scenario>](images/NN-<Scenario>.png)

<Preconditions; steps; cross-layer actions as "initiator -> receiver: data; effective condition"; failure semantics and runtime constraints; official reference links.>

| Scenario | Returned semantics | Verified by |
| --- | --- | --- |
| <failure scenario> | <status and body> | Code / PoC pending |

## Risks and Measures

<Optional; delete this section if empty. Keep it when there are pending items.>

| Risk | Measure (proposed / implemented) and verification condition |
| --- | --- |
| <compatibility, overload, state loss, configuration drift, old and new coexisting> | |

<Open acceptance items for the first phase.>

### Limitations and Pending Review

- <Item not yet verified and what evidence would confirm it.>

### Confirmations Needed

<Include in draft mode and when no parent L0 exists. List deferred decisions or "sync with L0", as applicable. In a draft with neither, state that no decisions are pending.>

- <Deferred decision or sync with L0.>

## Refactoring Analysis

<Optional; delete this section if empty.>

| Current implementation | Verified capability (fixed commit) | Target owner and migration direction |
| --- | --- | --- |
| <repository / component> | | |

## Appendix A: <title>

<Optional. Include reference material such as raw evidence or current-implementation detail. Place all appendices after the main sections.>
