# L1 Key Flows

## Scenario List

- Merge the official scenarios of the selected component (guides, recommended deployment paths) with the scenarios this system requires.
- Mark each scenario `First phase`, `Validate per <scope>` (for example `Validate per provider`), or `Not included (<reason>)`. Localise these forms in `phase_values` in the structure spec.
- Cover at least: configuration publish and instance drain/offline, the main path and its failures, and the key scenarios of the selected component.

| Scenario | Source | Phase |
| --- | --- | --- |
| <scenario> | <official guide / system requirement> | <First phase, Validate per scope, or Not included (reason)> |

## Sequence Diagram per Flow

- Include a distinct sequence diagram image in each scenario subsection. Participant names match the overall architecture diagram.
- At wrap-up the number of first-phase rows must be covered by illustrated scenario subsections. The checker excludes subsections explicitly listed in another phase. Reviewers confirm which flow each diagram covers.
- Show success, failure, and asynchronous effect on the diagram with `alt`, `opt`, and `break` fragments.
- Text per flow: preconditions, steps, failure semantics, runtime constraints, links to official references.
- Drawing rules: the architecture-diagram-style skill (UML sequence).

## Cross-layer Actions

Write every cross-layer action as:

```
<initiator> -> <receiver>: <data exchanged>; <effective condition>
```

Example: `Order Admin -> Payment Admin: merchant id, currency, provider endpoint; effective after Payment Router loads it via watch and the provider health probe passes`.

Never write vague actions such as "notify the lower layer to add the endpoint"; name who starts, who receives, what is exchanged, and when it takes effect.

## Error Semantics

List error behaviour in at least one Key Flows table. Use one shared table for all scenarios or place tables under the individual scenarios. At wrap-up the checker warns about scenario rows missing a subsection for phases in `in_scope_phases` (by default, `First phase`). Shared or supporting subsections listed in `non_scenario_headings` are exempt from the scenario-image check. The default headings are `Error Semantics` and `Conventions`. Mark what still depends on measurement in a proof of concept.

| Scenario | Returned semantics | Verified by |
| --- | --- | --- |
| <no routing rule> | <status and body> | Code / PoC pending |
