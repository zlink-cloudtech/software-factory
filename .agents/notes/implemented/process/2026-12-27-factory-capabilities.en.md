# Note: Bringing productivity tools into the factory workflow

Status: implemented

## Problem

Retrospectives yield reusable lessons. Some belong in documentation. Others work best as skills or MCP services. Installing these artifacts directly in the current environment could let the worker proposing an improvement change the rules for accepting future work.

## Decision

Use the existing ticket and independent review process. The coordinator first confirms that a retrospective recommendation is worth implementing, then selects an explicit deliverable type. Workers develop productivity features in ordinary source directories and verify them first with offline examples. Integration covers the source merge only. Activation, network access, credential grants, and publication each require separate authorization.

All roles share a single documentation skill so project rules, skills, and generated platform files can rely on the same facts. The [documentation decision](2026-12-27-docs-learning.en.md) covers ownership, decision records, and translation direction.

## Alternatives

A separate productivity team would duplicate scheduling, retry, and merge logic. Keyword routing could misinterpret a request for an MCP example in a README as a request to build a service. Keeping lessons solely in retrospective reports would leave their usefulness in other contexts untested.

## Impact and verification

The [evolution guide](../../../../docs/evolution.en.md) maintains the current acceptance rules. Run `node --test test/productivity.test.mjs test/shared-skills.test.mjs test/update.test.mjs` to verify deliverables, distribution, and update safeguards. Structural checks cannot establish service semantics or how often skills trigger. Project tests and independent review remain necessary.
