# Note: Letting model votes authorize a merge

Status: rejected (Model responses cannot establish that an operator approved the current candidate.)

## Problem

When concurrent tickets await human confirmation, a short review verdict can look like permission to proceed. Even unanimous reviewers might miss a protected path or have examined a commit from before the latest repair. Carrying that verdict forward could let unchecked changes reach the base branch.

## Proposal

Give the reviewer and the evidence organizer one vote each. Merge immediately if both agree and involve an operator only if they disagree. We rejected this proposal because it would let free-form text change ticket state and could bypass an explicit requirement for human confirmation.

## Alternatives

Raising the vote threshold still cannot establish who approved which commit. The [merge policy](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/merge-policy.mjs) in the baseline before the refactor used project policy, ticket requirements and the actual diff to decide whether human confirmation was required. Operators can consult the review evidence when examining a specific candidate.

The current [local gate](../../../../src/core/rules.mjs) requires the same candidate to pass checks and independent review. A `ready` result means only that those local changes passed the gate. It cannot replace human approval or authorize a merge. The project handles [commits and merges](../../../../docs/architecture.en.md#context).

Run `node --test test/run.test.mjs test/gates.test.mjs` to verify that callers cannot supply their own approval, incomplete review evidence cannot pass and repairs require fresh checks and review. These tests do not measure review quality or verify project merge permissions.
