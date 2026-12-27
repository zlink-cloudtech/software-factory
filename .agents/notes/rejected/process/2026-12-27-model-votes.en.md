# Note: Letting model votes authorize a merge

Status: rejected (Model responses cannot establish that an operator approved the current candidate.)

## Problem

When concurrent tickets await human confirmation, a short review verdict can look like permission to proceed. Even unanimous reviewers might miss a protected path or have examined a commit from before the latest repair. Carrying that verdict forward could let unchecked changes reach the base branch.

## Proposal

Give the reviewer and the evidence organizer one vote each. Merge immediately if both agree and involve an operator only if they disagree. We rejected this proposal because it would let free-form text change ticket state and could bypass an explicit requirement for human confirmation.

## Alternatives

Raising the vote threshold still cannot establish who approved which commit. Under the current [merge gate](../../../../docs/operations.en.md#merge-gate-and-human-approval), the engine uses project policy, ticket requirements and the actual diff to decide whether human confirmation is required. Operators can consult the review evidence when examining a specific candidate.

Run `node --test test/engine.test.mjs test/merge-engine.test.mjs` to check that a simulated review verdict cannot determine the next step and that approval cannot carry over if the candidate changes or the human receipt disappears. These tests do not measure review quality.
