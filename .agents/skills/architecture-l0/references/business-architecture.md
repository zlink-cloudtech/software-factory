# Business Architecture Grid

## Contents

- [Purpose](#purpose)
- [Design Rules](#design-rules)
- [Status Marking](#status-marking)
- [Accompanying Text](#accompanying-text)
- [Drawing](#drawing)
- [Workflow](#workflow)
- [Example](#example)

## Purpose

The business architecture sits in the L0 domain analysis. It is a grid of horizontal value streams by vertical domain layers; each cell lists business capabilities. It answers "what must the system do, and which layer owns each thing", never "which component implements it".

## Design Rules

- **Several request types**: build the axis from the primary request type. Other request types reuse the same value streams when their order matches. Give them their own grid when the order differs.
- **Value-stream names** never reuse a layer name.
- **Value streams** follow the processing order of one business request (for example intake, identity and admission, validation, pricing, dispatch, response handling, metering). Give each value stream its concern in a table. A value stream is the full order a request may pass through, not one every request completes; explain early termination (for example cart rejected, stock unavailable) in text.
- **Domain layers** reuse the layering in System Responsibilities. Add a "shared foundation" row only for protocol-independent capabilities used by every layer. Capabilities each layer defines by its own rules or protocol (for example each layer's admission limits, timeouts, and retries) stay in their layer rather than the shared foundation.
- **Non-request capabilities** go in a separate area, never mixed into value streams. Operations management lists only operational needs shared by all layers (for example organisation, roles, cost analysis, settlement, reporting) as a horizontal row under the grid. Subsystem-specific operations go to that subsystem's L1. Capabilities that define and publish configuration (for example supplier catalog, pricing rules, fulfilment routing rules, configuration publishing) are excluded from the business architecture and refined in subsystem L1 documents.
- **Naming** uses business wording only: no plugin, resource, table, or other technical names, and no implementation location (that goes in text). Keep names short (about one to four words). Each capability appears once. For similar capabilities (for example discount vs coupon vs promotion), first write their boundaries in text, then decide whether to merge or list them side by side.
- **Stages a layer does not own** are empty cells in that layer's row; write no "done by" text in the grid.
- **Cell placement** follows where the capability takes effect and which layer's objects it acts on, not which system implements it today. A capability spanning read and write phases (such as a price quote that is computed once and reused at checkout) goes in the value stream that produces its result; state the read and write points in text.
- **Content sources**, in order: typical capabilities in System Responsibilities, capabilities already in the code baseline, and capabilities of industry reference projects verified against their source at a recorded version or commit. From reference projects adopt only capabilities judged "should add"; leave "optional" ones off the grid. Replace organisation-specific hierarchies (team, project, department) with a single "organisation" concept.

## Status Marking

Check each capability's status against the code baseline and apply recorded maintainer decisions.

| Status | Meaning |
| --- | --- |
| Existing | In the current code baseline and implemented in this layer |
| Needs refactoring | Exists, but misplaced (implemented in a system outside this layer), duplicated across systems, scattered, or non-standard |
| Target | Required by System Responsibilities or present in reference projects, not implemented yet. A layer not formally defined yet is entirely target |

How each status is drawn: the architecture-diagram-style skill (business grid).

Guidance for merged capability items: consider marking the item needs refactoring when any existing part is misplaced or duplicated, and keeping it existing when the existing part is in the right layer and only target extensions are missing. Raise unresolved status decisions that affect the design.

## Accompanying Text

- Value-stream concern table.
- Early termination: which stages can end a request. Consider stating which stages still run for terminated requests (for example metering).
- Scope of the shared foundation and what is deliberately excluded.
- Meaning of the three statuses.
- "Split notes": one bullet per boundary between similar capabilities, per misplacement, and per notable current state.
- Protocol-type capabilities (such as multi-channel order intake) may be expanded in a table of protocol families, interaction modes, and current carrier.
- A closing note on configuration capabilities (where they are refined) and on operations management (current state).

## Drawing

Layout, sizes, status drawing, and legend: the architecture-diagram-style skill (business grid). Keep diagram source, PNG, and text in sync, number the page, and update the diagram index.

## Workflow

Follow the architecture-design chapter loop and its roles.

1. **Design.** The main agent drafts layers, value streams, and the grid using system responsibilities, the fixed code baseline, and reference projects verified against source. An independent researcher can supply evidence.
2. **Content loop.** A fresh read-only review subagent checks coverage, layer and cell placement, naming, and status. When required, a separate fresh repair subagent revises the grid and text. Repeat until content review passes.
3. **Layout loop.** Apply the diagram-style layout loop to the exported PNG. Reopen content review if layout fixes change the meaning.
4. **Advance.** Record the results after both reviews pass. Continue with technical architecture and then subsystem split.

## Example

Fictional order platform with layers Storefront, Order, Payment, plus Shared foundation:

| Layer \ Value stream | Intake | Identity and admission | Validation | Pricing | Dispatch | Response handling | Metering |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Storefront | Cart intake | Customer sign-in | Cart validation | Promotion | | Order confirmation | Funnel metrics |
| Order | Order intake | Order limit | Stock check | Order total | Warehouse dispatch | Status notification | Order audit |
| Payment | Payment intake | Payer authorisation | Fraud screening | | Provider selection, provider failover | Receipt | Settlement metering |
| Shared foundation | Request tracking | Customer identity | Audit trail | | | | Event logging |

Operations row: Organisation, Roles, Cost analysis, Settlement, Reporting.

Early termination in this example: cart rejected at validation, stock unavailable at stock check, payment flagged at fraud screening. The payment layer has no pricing capability; prices and totals come from the order layer.

Split notes in this example:

- **Settlement metering vs settlement.** Settlement metering (Payment, Metering) records each settled amount during the request flow. Settlement (operations row) reconciles and pays out those records periodically and is not part of the request flow.
- **Customer sign-in vs customer identity.** Customer identity (shared foundation) resolves who the caller is for every layer. Customer sign-in (Storefront) is the storefront's own login interaction built on it.
