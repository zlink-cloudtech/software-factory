# Complete a change with Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

This guide assumes the preset is installed. First-time users can follow [Get started](../../README.en.md#start) to install Factory and try it in a sample repository.

## Select a project

1. Make sure you trust the project and its check scripts. Prepare dependencies and verify that the project has a baseline commit. Save existing work separately so there are no modified, staged or untracked files in the worktree.
2. Run `factory doctor` at the Git worktree root. Once all three checks pass, start `dsh web`, create a session for that project, select **Factory** and confirm `workspace-write` mode.
3. Pick a small change that the existing project check can verify. Handle one request at a time. Avoid saving files in another editor, switching branches or changing the index while the run is active.

> [!IMPORTANT]
> Project checks run local code. The sandbox limits writes, but scripts may still read environment information or access the network. Use trusted projects and keep credentials and private logs out of requests.

## Describe the expected behavior with examples

Include the problem, expected result, boundary cases and behavior to preserve in one message. For example, consider an order filter with a date range.

> When filtering orders by start and end dates, orders from the last evening disappear. Include the whole day in the store’s time zone. Preserve the current behavior for empty dates. Add regression tests for 23:59 on the end date and 00:00 the following day. Make the change, run the check and get a review.

If the time zone source is unclear, the product manager asks through DSH. You can answer “Use the time zone of the store that owns the order. If it’s missing, keep the project default.” Each clarification cycle allows three answers. After skipping a question, ask to continue in the original session to reopen it.

Check the goals, scope and acceptance criteria in the specification card. Select “Confirm” to start technical design. Select “Revise” or type feedback to return to the product manager. Once independent design review passes, Factory advances through all iterations automatically.

## Follow progress

| What you want to know | What to ask in the original session |
| --- | --- |
| Did Factory understand the request? | “List the tasks and acceptance criteria. Explain both date boundaries.” |
| Why is another change underway? | “Did the last check fail or did review find an issue? What will change this round?” |
| The model paused between stages | “Check the current run and continue if nothing is blocking it.” |
| You want to stop | Use DSH’s stop action. Then ask “Keep the files and tell me where we stopped and whether any operation is still pending.” |

Independent tasks can run in parallel. Every round ends with a project check. A fresh reviewer evaluates cumulative results after each iteration. A failed check or review can trigger up to two repairs per round, each followed by a new check. Factory delivers once all confirmed requirements pass.

If you see `blocked` or a pending attempt, follow the [recovery procedure](../operations.en.md#recovery). A new session cannot take over an existing run. Factory resumes or closes a run only on an explicit request with one-time authorization through DSH.

## Verify and hand off

In the DSH session, expand the Factory tool result that ended the run or queried its status. The acceptance summary shows the run ID and `ready` or `blocked`, plus the command, exit code and independent review verdict for the last recorded candidate. Missing receipts are marked as having no recorded result. A `blocked` summary also shows the stage and reason code. Recorded results may predate further worktree changes.

1. Ask the main session for evidence by criterion ID. For example, ask which test excludes midnight on the following day and what exit code the check returned.
2. Run `factory status --json` in the same worktree. The historical result applies to the current files only when `run.stage` is `ready` and `matches` is `true`. Inspect `git status --short` and `git diff`, and open new files separately. Manually verify high-risk behavior.
3. When satisfied, commit and deliver according to your project’s conventions. For further changes, deal with the current local edits first, then start a new request from a clean committed baseline.

Factory leaves the files in place and makes no commits or pushes. This version handles supported regular text files only. Write protection covers specific file names for project instructions, package manifests and lockfiles, plus `scripts/check` at the worktree root. Other manifests such as `Cargo.toml` and `pyproject.toml` receive no automatic protection. Check the [scope and limits](../operations.en.md#limits) for the exact names and restrictions on hidden paths, deletions and renames.
