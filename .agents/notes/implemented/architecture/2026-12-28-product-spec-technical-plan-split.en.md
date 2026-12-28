# Note: Product Spec and Technical Plan on separate lines

Status: implemented

## Problem

The demand line's product specification used to carry implementation task breakdown. A requester opening the Issue could not read who meets which problem in what scenario, what capabilities the product should provide, or how success is judged; technical tasks crowded the body and made the product-specification gate pull against the implementation plan. When technical tasks were produced on the demand side, development had no stand-alone, machine-checkable plan.

## Decision

The demand line publishes only the product specification and no longer generates implementation tasks; implementation tasks move to the development line. A `feat` specification is organised by user stories, scenarios and features, with each scenario listing its own acceptance criteria right next to it and features carrying unique identifiers that several scenarios can reuse. Cross-scenario rules, non-functional constraints, overall journey acceptance and non-goals each appear in one place; a simple request may omit the optional sections and no empty section is rendered. Specifications carry a version.

Entries follow the type: `feat` must be drafted from the product entry; `doc` defaults to the product entry; `refactor` and technical `bug` default to the technical entry with lightweight specifications (invariants and regression scope; reproduction conditions, expected and actual behavior, and regression acceptance); a product-behavior `bug` may choose the product entry. The lightweight `research` type is new and requires a research question, a testable hypothesis, a budget and a stop condition; it never enters a technical plan, coding or merge.

A ready codable Issue (including hand-created and older-format Issues, whose old task list is reference only) first receives an independent Technical Plan from the development line's Technical Planner, bound to the product-specification version, digest, feature and acceptance identifiers and the Issue revision. Before build, a deterministic machine gate checks structure only: references exist, requirement acceptance is covered, every task has a verifiable path, dependencies form no cycle, and a task has linked acceptance or a technical support reason; it uses no model opinion or score. A failed gate reruns the plan with the errors and never sends the request back to the demand side.

A change of baseline or Issue body invalidates the ready grant and makes the old plan stale, requiring a fresh manual ready grant; an explicit stop signal for a proposed change of product behavior returns the request to the demand side. Delivery evidence is split into task-local acceptance, integration verification and requirement-level acceptance; missing requirement evidence blocks before merge. Execution roles receive the current task, its related feature and acceptance text and pointers to global constraints by default, and can load the full specification and plan from those pointers. A single-queue project keeps its entry, start, stop and resume semantics and internally follows the isolation order product-specification gate → Technical Plan and its gate → coding.

The public-text check covers all parts of the product specification, research Issue fields and task titles that enter a PR; URLs, suspected credentials or absolute local paths block publication with the field path named and a redaction prompt, never silently editing the original. Protected-path rules are not relaxed.

## Alternatives considered

- Keep task generation inside the demand line: the product specification would keep mixing in implementation detail, and tasks generated there would not yet bind the version and digest of the published specification.
- Write the Technical Plan back into the Issue body: that would invalidate the ready grant and break the Issue's single source of truth for the product specification.
- Let the pre-development gate introduce model judgement or scores: this violates the rule that the gate relies only on observable structure, and results would not be reproducible across models or prompts.

## Impact and verification

[Specification](../../../../docs/specification.en.md), [pipelines](../../../../docs/pipelines.en.md), [architecture](../../../../docs/architecture.en.md) and the [operations runbook](../../../../docs/operations.en.md) are synced in Chinese and English. Verify with `npm run check` and `factory docs check`; new behaviour is covered by `test/spec-schema.test.mjs`, `test/planning.test.mjs`, `test/issues.test.mjs`, `test/backlog.test.mjs` and `test/product-spec.test.mjs`. Protected-path adapters, the scheduler, the PR writer and skill sources are outside this ticket; wiring plans/evidence into PR descriptions and syncing skill sources remain for maintainers.
