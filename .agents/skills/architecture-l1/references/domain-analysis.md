# L1 Domain Analysis

## Contents

- [Value Streams](#value-streams)
- [Subdomains](#subdomains)
- [Activities](#activities)
- [Data Entities](#data-entities)
- [Domain Model and Aggregates](#domain-model-and-aggregates)
- [Reference Implementations](#reference-implementations)
- [Example](#example)

Start from the L0 capability cells of this layer and break them into value stream by subdomain, then derive activities, entities, and aggregates. Drawing rules for the domain architecture and domain model diagrams are in the architecture-diagram-style skill.

## Value Streams

- Reuse the L0 value streams and their order on the horizontal axis; do not rename them. With no parent L0, use the assumed parent L0 axis recorded in the L1 (see the architecture-l1 rules).
- Keep columns for stages this layer does not own; annotate the owning layer under the column header (for example "Pricing (done by the order layer)") and leave the cells empty. Never write "done by layer X" inside a cell; it reads like an activity of this layer.
- If a capability executes at a different stage than its L0 cell (for example a provider-specific limit check that needs the provider chosen first), place it at the execution stage and record the evidence. If the finding changes the L0 conclusion, reopen the affected L0 chapter and review the revised placement with its dependents.

## Subdomains

- Split vertically by the responsibilities in the subsystem that make decisions and hold data; cover every role in the subsystem, including the configuration publisher (admin).
- A row label may append the carrying component ("Provider selection / Payment Router"), but the subdomain is never named after a component.
- Describe each subdomain in a table: subdomain (carrier), L0 value streams, activities and data boundary (which entities it reads and writes).
- List asynchronous activities separately: publishing, discovery, collection, event subscription. They update configuration or runtime views independently of a single request.

## Activities

- Write verb-object phrases; only what that subdomain does at that stage.
- Show request progress and label branch conditions on the path.
- Connect rejection, timeout, cancellation, and other termination paths to a terminal activity. From the entry, the request path must reach every terminal state, including failure and early termination.

## Data Entities

- Record which activity creates, reads, or updates each entity.
- Classify each entity as configuration, request state, or runtime state. Put runtime-state entities on the domain architecture diagram when the system holds or persists them. A non-persisted runtime view that is a key input (for example a provider health view) may appear as a runtime-state source marked "not persisted, rebuilt from <source-system>"; it stays out of the domain model, and its recovery goes in component responsibilities.
- Data the subsystem only reads from another system is drawn as an external source, not a domain object. A composite entity may expand its members (for example a routing rule made of conditions and targets).
- Shapes, arrows, colours, and placement: the architecture-diagram-style skill (domain architecture).

## Domain Model and Aggregates

- Keep only data the system holds. Test: does the system create, read, or update it?
- Aggregate table columns: aggregate root, data held and relations (attributes, associations, multiplicity), lifecycle and invariants (publishing, constraints).
- Split an entity out only for data with a real multi-step lifecycle; keep one-shot results (such as a single selection result) as attributes.
- Runtime state a component computes and does not persist (for example the in-memory provider health view) is not a domain object; describe its recovery after loss in component responsibilities.
- Deployment units, processes, and clusters go in technical architecture.
- Separate configuration from request state.

## Reference Implementations

- Compare the selected component with at least two peers. Verify each against its source at a fixed version or commit.
- Table: reference project, evidence relevant to this layer (with version), insight for the domain split.
- Summarise the commonality in text; leave vendor resource names, metric formats, algorithms, and protocols to the technical architecture mapping.

## Example

Fictional payment subsystem of an order platform:

| Subdomain (carrier) | L0 value streams | Activities and data boundary |
| --- | --- | --- |
| Payment intake (Payment API) | Intake, Identity and admission | Parse request, check payer token, create payment; reads Merchant, creates Payment |
| Risk check (Payment API) | Validation | Screen payment for fraud; reads Risk rule, updates Payment. Flagged: reject |
| Provider selection (Payment Router) | Dispatch | Pick provider by currency and health; reads Routing rule, updates Payment. No rule: reject |
| Execution (Payment Executor) | Dispatch, Response handling | Call provider, fail over once, return receipt; updates Payment |
| Settlement metering (Payment Ledger) | Metering | Record settled amount; updates Payment |
| Configuration publishing (Payment Admin) | None (asynchronous, outside the request flow) | Publish merchants and rules; creates and updates Merchant, Risk rule, Routing rule |

Asynchronous activities: Payment Router loads routing rules via watch; a health probe refreshes the provider health view.

Merchant, Risk rule, and Routing rule are configuration entities; Payment is request state.

The Pricing column stays empty for this subsystem; its header is annotated "Pricing (done by the order layer)".

| Aggregate root | Data held and relations | Lifecycle and invariants |
| --- | --- | --- |
| Payment | Id, amount, currency, provider, state, attempts (provider and outcome per call, at most 2); belongs to 1 Order | Created on intake; the provider outcome moves it to captured or failed exactly once. Failed is terminal. Captured is followed by settled when settlement metering records it; never re-captured. Attempts are attributes because each is a one-shot result with no lifecycle of its own |
