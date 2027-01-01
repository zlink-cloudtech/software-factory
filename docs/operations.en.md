# Factory CLI guide

<a href="operations.md">简体中文</a> · <a href="operations.en.md">English</a>

Use `factory` to install or remove the DSH Web preset, check whether a project is ready for a new run, and query local run records. To install the CLI, see [Get started](../README.en.md#start). Run diagnostics and queries from the target Git worktree root as the OS user running DSH.

```sh
factory --version
factory help
factory help install
```

Use `factory help <command>` for the full syntax. You can also run `factory install --help` or `factory help docs check`. For commands that support JSON, `factory --json status` and `factory status --json` are equivalent. Successful commands exit with `0`. Invalid arguments, failed operations, and failed diagnostics return `1`.

<a id="profile"></a>

## Preview, install, and remove the preset

Use the same `DSH_HOME` for installation, removal, and launching Web. It defaults to `~/.dsh`.

```sh
factory install dsh --dry-run --json
factory install dsh
```

In the preview, `installed` describes the current installation and `wouldChange` indicates whether applying the command would update the registration. After applying it, `changed: true` means the command made a change. Restart Web to load it. Keep the installation in place because the preset loads the plugin from that location.

If you see `DSH_VERSION` or `PNPM_MISSING`, check the DSH version and whether pnpm on your `PATH` is directly executable. For `PROFILE_CONFLICT`, check the target DSH Web profile for duplicate preset names, plugin registrations, and existing package links.

Before moving the Factory installation, use `factory` from that installation to remove the preset. Restart Web after applying the change.

```sh
factory uninstall dsh --dry-run
factory uninstall dsh
```

Removal clears this package's Web registration and link. Project files, run records, and other plugins remain available.

## Check whether a new run can start

```sh
factory doctor
factory doctor --json
```

`doctor` reports three checks. In JSON, look under `checks` for each check's `ok` value and any failure reason.

| Check | How to read it |
| --- | --- |
| `dsh` | Checks the version and preset installation. If the preset is unregistered, the command exits with `1` even if the project and storage checks pass |
| `project` | Checks the worktree and baseline and shows the check command Factory selected. For `NOT_GIT_ROOT`, `DIRTY`, and `CHECK_MISSING`, check the current directory, existing changes, and [project check configuration](architecture.en.md#interfaces), respectively |
| `storage` | Checks the local records. `ACTIVE` means the worktree already has an unfinished run. Use `factory status --json` for details |

Index entries marked `assume-unchanged` or `skip-worktree` cause the project check to report `DIRTY` even when `git status` shows a clean worktree. Sparse checkout can also set `skip-worktree`.

<a id="observe"></a>

## Read runs, events, and metrics

```sh
factory status --json
factory history --json
factory metrics
```

- **Latest run.** Use `run.id`, `revision`, `stage`, and `reason` from `status` to identify the record. With no run on record, `run` is `null`. For an existing record, `matches: false` means the worktree has changed or could not be verified. To confirm the current changes passed acceptance, check that `run.stage` is `ready` and `matches` is `true`.
- **Events for a run.** `history` returns up to 100 of the most recent matching stage events in chronological order. Filter by run with `factory history <run-id> --json`. Compare `stage` and `nextStage` for transitions, and use `kind`, `exitCode`, and `reason` to locate where work stopped.
- **Worktree totals.** `metrics` summarizes run states, repairs, recorded check failures, and stage durations. Add `--json` to see the individual fields. `pending` counts runs with a recorded stage start that still awaits completion. `checkFailures` counts recorded nonzero project check exit codes, so a run that ultimately becomes `ready` can still contribute to the count.

The query's `ok` reports whether the lookup succeeded. Use `run.stage` for the run outcome. When the stage is `blocked` or `pendingSince` has a value, record the run ID, revision, and reason code and follow [Handle a blocked or interrupted run](guide/README.en.md#recovery).

## Find documentation and validate the manuals

```sh
factory context
factory docs check
```

`context` looks for standard local documentation entry points in the current directory and reports gaps. `docs check` validates the Chinese and English manuals bundled with the running version of Factory. It checks file pairing, common Markdown structures, and local links, and reports where it finds issues.
