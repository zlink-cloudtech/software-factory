# Note: Allocating native worktrees by purpose

Status: implemented

## Problem

An untracked file in a developer’s checkout can make a test pass locally even when the commit lacks a required input. Concurrent edits can also move the baseline. Reviewers need to know which changes the checks covered. Operators need to know which run still occupies the worktree.

## Decision

DSH Web now uses the clean worktree selected by the developer. The [run service](../../../../src/core/run.mjs) permits one run at a time in that worktree and checks the main session, revision and workspace state before advancing. The [workspace module](../../../../src/local/workspace.mjs) computes a candidate fingerprint from the base commit, branch, index and file changes. Checks and independent review must cover the same fingerprint. An interrupted run retains the files and its claim on the worktree. Resuming or closing requires one-time authorization from DSH. Closing releases the worktree for another run and leaves the files in place.

Separate checkouts by purpose applied only to the baseline before the refactor. The [engine](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/engine.mjs) allocated worktrees for development, each candidate check and serial integration at the cost of additional disk space and time. The [workspace provider](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/adapters/workspace.mjs) used Orca or Git to create each worktree and checked its identity and cleanliness against the original handle on release. If the removal receipt went missing, retrying by path alone could delete a directory someone else had reused.

## Alternatives

Copying a development directory carries untracked inputs into checks. Repeatedly cleaning one checkout could destroy evidence needed for repairs. Letting each role create its own worktrees would deprive the engine of a common way to verify allocation and release.

## Impact and verification

Run `node --test test/workspace.test.mjs test/run.test.mjs test/recovery.test.mjs` to verify worktree ownership, candidate changes and recovery from interruptions. The tests use temporary Git repositories and a simulated host. The [limits of locking and isolation](../../../../docs/architecture.en.md#risks) still apply. Other processes under the same OS account can edit the files.
