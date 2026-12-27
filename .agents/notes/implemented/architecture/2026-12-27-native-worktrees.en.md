# Note: Allocating native worktrees by purpose

Status: implemented

## Problem

An untracked file in a developer’s checkout can make a test pass locally even when the commit lacks a required input. Concurrent tickets can also move the integration base. Reviewers need to know which commit passed the checks. Anyone cleaning up a directory needs to establish that it still belongs to the same allocation.

## Decision

The [workspace provider](../../../../src/adapters/workspace.mjs) creates a worktree through Orca or Git and returns a handle identifying that allocation. The [engine](../../../../src/engine.mjs) requests separate worktrees for development, each candidate check and serial integration. Checks and review use the same candidate commit. Integration starts from the latest base. The engine verifies the repository, branch, commit and worktree identity and refuses to reuse an active allocation.

On release, the original provider accepts only the original handle and checks the worktree’s identity and cleanliness again. A failed release leaves the allocation and its recorded details for operator inspection. Even if a removal receipt goes missing, the provider never retries deletion using the path alone.

## Alternatives

Copying a development directory carries untracked inputs into checks. Repeatedly cleaning one checkout could destroy evidence needed for repairs. Letting each role create its own worktrees would deprive the engine of a common way to verify allocation and release.

## Impact and verification

Each round incurs the disk and time cost of another checkout. Run `node --test test/workspace.test.mjs test/workspace-engine.test.mjs` to check how the system handles the wrong commit, worktree reuse and release failures. The tests use temporary Git repositories and a simulated Orca command and cannot verify the live host service. The [isolation boundary](../../../../docs/architecture.en.md#isolation-and-worktrees) covers working files. Processes under the same OS account still share its permissions.
