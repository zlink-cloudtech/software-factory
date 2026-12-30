# System Relationship Diagram

## Lines and Labels

- Solid line: main flow. Dashed line: association (configuration write, watch, configuration push, registration, installation, dependency).
- Same colour for one main flow; record the colour legend.
- Stereotype labels `«watch»`, `«REST API»`, `«gRPC»`; auxiliary info on a second, smaller line.
- Protocol and direction match the real call. Show bidirectional calls and associations with suitable arrows.
- Distinguish management plane, control plane, and data plane relations.
- Make execution context explicit: extensions execute inside their host process; install packages are deliverables, not runtime nodes.

## Flow Numbering

- To show a full business flow, number lines within one path in execution order.
- Mutually exclusive branches: `3.a`, `3.b`, each with `[condition]` stating when that path is chosen.
- Number only flows where order matters.

## Independent Systems and Storage

- Each independent system (cache, message queue, relational database, object storage) gets its own node, connected to each caller with the dependency type and direction.
- If grouping is needed, use a frame and keep the member nodes and their individual lines.
- Storage nodes show the system name; database names and similar details go in text.

## Plugins

Plugins use the plugin colour and connect to the host process node by a dashed line without arrowhead, meaning they execute inside it. Choose by count:

- **Expanded** (few plugins, specific ones matter): unfilled dashed rounded frame titled with the runtime or plugin type; one node per plugin inside, stacked vertically, same size.
- **Collapsed** (many plugins, or the specific list does not matter): one stacked node (two or three offset identical nodes) labelled `Plugins`; the list goes in a text table or L2.

## Cross-system Nodes in L1

To make traffic start and end somewhere, an L1 diagram may include key nodes of other systems on the path (entry, egress, final upstream), coloured by owner, at node granularity, with intermediate hops omitted. Their internals are not drawn.

## Example

Order platform, payment path in `#82b366`, associations in `#000000`:

```
Storefront --1 «HTTPS»--> Order API --2 «gRPC»--> Payment API --3 «gRPC»--> Payment Router
Payment Router --4 «gRPC»--> Payment Executor
Payment Executor --5.a [card] «REST API»--> Card Provider
Payment Executor --5.b [wallet] «REST API»--> Wallet Provider
Payment Executor - - «write» - -> Payment Ledger
Payment Admin - - «config write» - -> Config Store <- - «watch» - - Payment Router
```

This is the payment subsystem's L1 diagram: payment nodes use the own colour; nodes of other subsystems (Storefront, Order API) use the adjacent colour; external services (providers) use the caller/external colour. They are drawn only to give the path a start and an end. Config Store is owned by the payment subsystem and uses the own colour.
