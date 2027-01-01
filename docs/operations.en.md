# Single-machine operations

<a href="operations.md">简体中文</a> · <a href="operations.en.md">English</a>

[Installation and removal](#profile) · [Requirements](#limits) · [Status and metrics](#observe) · [Recovery](#recovery) · [Backups](#backup) · [Migration](#orca-run)

Factory separates records by OS user and Git worktree. Except for installation and removal, run these operations from the target worktree root as the user running DSH. Submit development and recovery requests in the **Factory** session.

Run `factory help` for a command overview, or run `factory help install` or `factory install --help` for a command's usage and options. You can also specify the full subcommand, as in `factory help docs check`. For commands that support JSON, `factory --json status` and `factory status --json` are equivalent.

<a id="profile"></a>

## Check installation and removal scope

For the initial setup, follow [Get started](../README.en.md#start). Use the official npm installation of DSH and the same `DSH_HOME` in your terminal and the environment launching Web. The default is `~/.dsh`. Plugin management requires a directly executable pnpm. Stop sessions using the old preset and back up the existing Web configuration before installation.

```sh
factory --version
dsh --version
factory install dsh --dry-run --json
factory doctor --json
```

The preview composes a temporary profile. `installed` describes the current registration. `wouldChange` indicates whether applying the command would modify it. `doctor` checks installation, prerequisites for a new run and local record status. It exits with a nonzero status before installation. After the static checks, restart Web and verify that it lists exactly one **Factory** preset.

| Symptom | Action |
| --- | --- |
| `DSH_VERSION` or `PNPM_MISSING` | Check versions and `PATH`. DSH must resolve the configuration parser it ships. Some pnpm installations skip the step that creates a native executable. A wrapper that runs in a terminal may still fail when started by the host |
| `PROFILE_CONFLICT` | Check the base, Web and Factory entries in `profiles/web/package.json`. Look for duplicate or old role presets, patches overriding the preset, links to a different installation or a package of the same name resolved first from DSH’s installation. Keep other plugins intact and resolve conflicts through their original installers |
| `INSTALL_FAILED` | Inspect DSH plugin manager diagnostics, disk space and profile permissions. Check the actual registration before acting. Avoid forced reinstalls or overwriting the profile |
| The preset is visible but cannot advance | Confirm a local directory, a tool-capable model and `workspace-write` mode. Check the version and profile used by the running DSH instance. Sandbox or plugin capabilities can still prevent execution at runtime |

Before upgrading or moving the installation, check for unfinished runs. Uninstall with the command from the original installation, then restart Web.

```sh
factory uninstall dsh --dry-run
factory uninstall dsh
```

Removal asks DSH to remove only this package’s Web registration. Project files, run records and other plugins stay in place. Repeating installation or removal causes no further change once the target state is reached. Install the new package’s plugin after upgrading.

<a id="limits"></a>

## Requirements and limits

- Use a trusted, local Git worktree with at least one commit. Prepare dependencies and keep the worktree and index clean. Avoid sparse checkouts, index flags that hide tracked changes and projects that rely on external content filters.
- The baseline must provide a [project check](architecture.en.md#interfaces). It runs locally in the foreground without interaction. Direct generated files to Git-ignored directories. Keep credentials out of the working directory and requests.
- Each candidate can include up to 32 Git-visible changed files, up to 512 KiB per file and 2 MiB of diff per file. Only additions and edits of regular UTF-8 text files are accepted. Existing executable bits must be preserved. Links, deletions, renames, binary files, hidden paths and dependency directories are outside scope.
- Tools block writes by file name or path, using case-insensitive matching. The following names are protected in every directory.
  - Project instructions include `AGENTS.md`, `AGENTS.<tag>.md`, `CLAUDE.md` and `CLAUDE.local.md`. The `<tag>` segment consists of one or more ASCII letters, digits, underscores or hyphens.
  - Package manifests and lockfiles include `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock` and `bun.lockb`.
- The `scripts/check` rule applies only to that path relative to the worktree root. Other manifests such as `Cargo.toml` and `pyproject.toml` receive no automatic protection. Check scripts may still depend on editable code and tests. Maintainers should look for weakened tests.
- A role stage has a ten-minute deadline shared by all tasks in a build round. Each check, question and authorization has two minutes. Cleanup can take longer. Allow up to three answers per clarification cycle, two design revisions per specification and two repairs per build round.

<a id="observe"></a>

## Read status and metrics

```sh
factory status --json
factory history --json
factory metrics --json
```

Successful commands exit with `0`. Invalid arguments, failed operations and unsuccessful diagnostics exit with `1`. For a query, `ok` indicates whether the query succeeded. A query for a `blocked` run can succeed. Omit `--json` for a text summary.

| Output | Interpretation |
| --- | --- |
| `status` | A null `run` means this worktree has no records. Check `id`, `revision`, `stage`, `rounds` and `reason`. A false `matches` means the worktree has changed or could not be verified. A historical `ready` result remains in the record |
| `history` | Append a run ID to filter. Returns the most recent 100 events in chronological order. Use revision within each run. `stage` is the attempted stage, `nextStage` the committed stage and `round` the number of saved candidates. If `started` has no completion event, check processes first |
| `metrics` | `runs` is the sum of `ready`, `closed`, `blocked` and `active`. `pending` counts runs within `active` with a committed start awaiting completion. A `blocked` run still reserves its worktree |
| Attempts and timings | `repairs` counts repair starts, `checkFailures` counts only nonzero check exit codes recorded in history and `reviewChanges` counts reviews requesting edits. `denied` counts observed tool permission or review gate refusals during role execution. Under `stages`, `attempts`, `meanMs` and `maxMs` cover attempts with recorded durations only. `reasons` aggregates event reason codes |
| Scheduling | `designReturns` counts returns from design review and `iterations` counts passed iterations. `buildRounds` and `tasks` count builds and tasks producing candidates. `peakParallelism` is the largest batch in recorded candidates |

For example, a recorded nonzero exit followed by a successful repair can produce both `ready = 1` and `checkFailures = 1`. If a check changes the candidate and exits with `1`, Factory records `DRIFT` without a valid check receipt. The count stays unchanged. A zero count therefore cannot prove that no check ever failed.

Investigate the host first if `SANDBOX` keeps recurring. If repairs increase, compare check exit codes and review verdicts by run ID to distinguish test failures from missing requirements. There are no fixed alert thresholds or background collectors.

<a id="recovery"></a>

## Recover from a fault

1. **Check the record.** Note the run ID, revision, stage, stop reason and `pendingSince`. Check the main session, child sessions and project check processes in DSH. Elapsed time or silence alone cannot prove a process has exited.
2. **Preserve the worktree.** Stop other writes. Verify the branch, commit, index and working files in the original project. Examine untracked files separately. If a process might remain, identify its owner and wait or stop it through the host. Never delete the lock or roll back files automatically.
3. **Use the reason code.** `recoverable` only indicates potential eligibility for retry. Recovery also requires the original session, a resolved fault, no residual processes, the original stage input and DSH authorization for this action.

A build or repair child can submit a summary of at most 2,000 UTF-16 code units. After a rejected submission, that child can only correct and resubmit its summary. Existing edits stay in place. A blocked stage can still leave local changes. If the stage produced no new candidate, inspect the worktree and use the recorded receipts to determine whether checks and review ran. When `recoverable` is false, inspect the worktree before requesting closure.

```sh
git status --short --branch
git rev-parse HEAD
git diff --cached
git diff
```

| Symptom or code | Next action |
| --- | --- |
| `BUSY`, `ACTIVE`, `STALE`, `NOT_OWNER` | Another execution, an unfinished run, a changed revision or a different session owns the work. Read the latest status in the original session. Avoid resending stale requests |
| `NOT_GIT_ROOT`, `DIRTY`, `CHECK_MISSING` | Return to the correct root, handle existing changes and confirm the baseline includes a working check |
| `INTERRUPTED`, `CANCELLED`, `TIMEOUT`, `HOST_FAILURE` | Check processes and files. Treat `pendingSince` without a running process as an unfinished attempt. Request recovery only when the conditions above hold |
| `CAPABILITY_MISSING`, `SANDBOX` | Fix host configuration or sandbox availability. Keep the restricted permissions. Never switch to unrestricted execution. Follow the interruption checks before deciding whether to resume |
| `DRIFT`, `WRITE_MISMATCH`, `NO_CHANGE`, `BAD_RESULT`, `REVIEW_INCOMPLETE`, `CLEANUP_FAILED`, `REPAIR_LIMIT`, `CLARIFY_LIMIT` | Preserve files and inspect conflicts, evidence or cleanup. These blocks cannot be retried directly. Request closure once the worktree is understood |
| `AUTH_REQUIRED`, `NOT_RECOVERABLE` | One-time authorization is missing or the state cannot be resumed. Never ask a model to infer consent. Check DSH approval policy and the actual run state |
| `CLARIFY_UNANSWERED` | The question and draft still await an answer. Explicitly ask to continue in the original session to see the same question again |
| `SPEC_REQUIRED` | Unfinished legacy runs support inspection and authorized closure only. Check the workspace before requesting closure |
| `DESIGN_LIMIT` | Design revisions exhausted. Inspect requirements, impact and findings, preserve files and request closure |
| `CAPACITY` | No child slots available. Wait for capacity and inspect the worktree. Preserve partial edits and request closure if any writes remain |
| `TESTS_FIRST` | This implementation did not retain a change to a planned regression test. Verify the tests-first rule and the worktree, preserve files and follow the blocked-run procedure |
| `STORAGE` | Stop related work. Check disk space, permissions, the database pair and backups. Do not substitute an empty database |

**Resume**　In the original session, say “I checked the worktree and processes. Ask to resume this interruption.” Review the action, run ID and revision in the prompt before deciding on one-time authorization. Resuming restores the stage to a runnable state. Execution requires a subsequent step.

**Close**　If a write was partial, recovery is impossible or the original session is lost, use a Factory main session in the same worktree. Ask “Request closure of the unfinished run and keep all changes.” Authorization moves the run to `closed` and releases its reservation without granting a pass. Handle the preserved changes manually before starting from a clean baseline. The CLI has no forced unlock or approval command.

<a id="backup"></a>

## Back up and restore records

The `workspaceKey` from `factory status --json` or `factory doctor --json` identifies `~/.software-factory/v1/<workspaceKey>/`. It derives from the canonical worktree root. Changing branches retains the key. Moving the project changes it. Switching OS users changes the storage location.

If another program moves a database file between Factory’s initial check and opening it for writing, SQLite may leave an empty file at the original path. Factory rechecks the file identity and stops with `STORAGE` before executing any SQL against that file. Preserve the entire failed state before restoring, including the empty file and the displaced original.

Recursive copies can lose directory permissions. For both backup and restore, create the private destination directory with mode `0700` before copying any files. After each copy, use `stat` to independently verify that the current user owns the destination directory and all files, with mode `0700` for the directory and `0600` for files.

1. Stop related DSH instances. Confirm there are no active children, commands or database writers. Separately preserve the baseline, local changes and session information needed for recovery.
2. Copy all files from the worktree’s record directory to the backup directory, including `runs.sqlite`, `lock.sqlite` and any associated files. Keep these files out of Git.
3. Save the failed state separately first. Restore a matching complete backup under the same user and project path. Recheck status, history and the worktree. Stop and investigate manually if revisions or files differ. Restoring Factory’s databases cannot restore a DSH session.

Routine queries show limited fields. Snapshots may contain requirements, paths and review evidence. DSH retains its own session history. This version does not automatically purge history. Monitor free space and manage backups under project data policies. Checksums help detect damage but cannot prove that the same OS user has never altered the data.

<a id="orca-run"></a>

## Migrate from earlier versions

Orca groups, queues, distributed execution and approval backends are outside the current runtime. Stop tasks in their original systems, back up the data and remove legacy presets with the original installer. Run records do not migrate automatically. This version does not take over or clean up old installations. Maintainers still manage the repository’s GitHub PR and release process.
