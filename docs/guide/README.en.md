# Complete a change with Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

Follow [Get started](../../README.en.md#start) to install the preset. You can use your own project or [try it in a temporary repository](#demo).

## Select a project

Roles use the main session’s model by default. You can [configure role models](../operations.en.md#models) before or during a run.

1. Make sure you trust the project and its check scripts. Prepare dependencies and verify that the project has a baseline commit. Save existing work separately so there are no modified, staged or untracked files in the worktree.
2. Run `factory doctor` at the Git worktree root. Once all four checks pass, start `dsh web`, create a session for that project, select **Factory** and confirm `workspace-write` mode.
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

If you see `blocked` or a pending attempt, follow [Handle a blocked or interrupted run](#recovery).

## Verify and hand off

In the DSH session, expand the Factory tool result that ended the run or queried its status. The acceptance summary shows the run ID and `ready` or `blocked`, plus the command, exit code and independent review verdict for the last recorded candidate. Missing receipts are marked as having no recorded result. A `blocked` summary also shows the stage and reason code. Recorded results may predate further worktree changes.

1. Ask the main session for evidence by criterion ID. For example, ask which test excludes midnight on the following day and what exit code the check returned.
2. Run `factory status --json` in the same worktree. The historical result applies to the current files only when `run.stage` is `ready` and `matches` is `true`. Inspect `git status --short` and `git diff`, and open new files separately. Manually verify high-risk behavior.
3. When satisfied, commit and deliver according to your project’s conventions. For further changes, deal with the current local edits first, then start a new request from a clean committed baseline.

Factory leaves the files in place for you to inspect and commit. See [Candidate limits](../architecture.en.md#limits) for supported text changes and protected paths.

<a id="recovery"></a>

## Handle a blocked or interrupted run

1. **Identify the run.** In the original project, use [the CLI's run queries](../operations.en.md#observe) to record the run ID, revision, stage, reason code, and `pendingSince`. Check in DSH whether the main session, child sessions, or project checks are still running.
2. **Inspect the worktree.** Pause other writes and check the branch, commit, index, and local changes, including untracked files. Wait for remaining work or stop it through DSH. Keep the files and local records available for inspection.
3. **Decide how to proceed.** After addressing the cause and confirming the processes have stopped, check `recoverable` and whether the worktree still matches the state at the start of the interrupted stage.

- **Resume.** If the record permits recovery and the worktree still matches, ask to resume in the original Factory session. Check the operation, run ID, and revision in DSH before authorizing it once. A successful resume makes the stage eligible to run again.
- **Close.** If recovery is unavailable, the original session is gone, or partial edits remain, ask a Factory session in the same worktree to close the unfinished run and keep the changes. Authorizing closure sets the state to `closed` and frees the worktree for a future run. Inspect and handle the remaining changes before starting again from a clean baseline.
- **Continue clarification or confirmation.** If the DSH session's tool result shows `CLARIFY_UNANSWERED`, Factory is waiting for a valid response to a clarification question or a specification confirmation prompt. Ask to continue in the original session to see the prompt again.

If you encounter `STORAGE`, stop related operations. If `factory status --json` returns `STORAGE` in the top-level `code` field, use `factory doctor --json` to read `workspaceKey` and `checks.storage.code`. Before attempting recovery, check disk space, permissions, and the [record files](../architecture.en.md#local-storage).

<a id="demo"></a>

## Try it in a temporary repository

Use a temporary Git repository to try Factory on a failing test. Install the preset and configure DSH Web first.

```sh
demo="$(mktemp -d)"
cd "$demo"
git init -q
printf '%s\n' '{"name":"demo","scripts":{"test":"node --test"}}' > package.json
printf '%s\n' 'module.exports = (a, b) => a - b' > sum.js
printf '%s\n' 'require("node:assert/strict").equal(require("./sum")(2, 1), 3)' > sum.test.js
git add package.json sum.js sum.test.js
git -c user.name=Demo -c user.email=demo@example.invalid -c commit.gpgSign=false commit -qm "Add failing example"
npm test
```

The example function subtracts. At this point, `npm test` should fail with an actual value of 1 and an expected value of 3. Confirm that failure before starting the project session.

```sh
factory doctor && dsh web
```

For the sample project, the diagnostic should confirm the DSH installation, show `npm test` as the project check and report that local records are available. Open a new session for the project in DSH Web, select **Factory**, confirm that permissions are set to `workspace-write` and send the following request.

> Fix addition. Two plus one currently gives one and should give three. Keep the existing test and add a case verifying that -2 plus 1 gives -1. Run the check and get an independent review.

When Factory reports `ready`, run `npm test` in the same repository. Both addition cases should pass. Check the local diff and inspect any new files before committing.
