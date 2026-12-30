# Locate, back up, and migrate ticket data

<a href="storage.md">简体中文</a> · <a href="storage.en.md">English</a>

If tickets seem to disappear after switching worktrees, run this command at the project’s Git root. It identifies the store in use. Verify the location before considering migration.

```sh
factory storage status
```

| Result | Meaning and next step |
|---|---|
| `provider` is `sqlite` and both `id` and `dir` are `null` | Unregistered. This is normal before the first write. If you expected history, check whether this is another clone |
| `dir` has a value | This is the project state directory. Check the ticket count in `tickets` and find run records under `runs/` |
| `provider` is `files` | The project still reads and writes the legacy `.factory/state` directory until migration |
| `migrationRequired` is true | Linked worktrees have legacy data. Check each entry in `sources` and follow the [migration procedure](#migration) to back up |

## State directory and precedence

Worktrees sharing a Git common directory share a project ID. A separate clone has its own queue even when it uses the same remote. The first write or migration records the ID and storage root in `factory-storage.json` inside the Git common directory, outside version control.

The shared storage root `home` defaults to `~/.factory`. New projects use SQLite built into Node.js 22.13+, with the database at `~/.factory/projects/<uuid>/state.db` by default. The same directory can hold `runs/`, `issues/`, and `activity.jsonl`. Keep ticket bodies, approval records, logs, and backups in private local storage.

Before registration, precedence is the global `--state-dir <absolute-path>`, then `FACTORY_HOME`, then `storage.path` in the main worktree’s `.factory/local.json`, then the default location. For example, use this local setting.

~~~json
{"storage":{"provider":"sqlite","path":"~/factory-data"}}
~~~

After registration, omitting the path reuses the original location. A conflicting path stops the command to prevent a second queue. Check arguments, environment variables, and local settings. Restore the original path and check status again.

<a id="migration"></a>

## Migrate legacy files to SQLite

**Stop all writers first.** Work from the primary checkout. Migration retains old files. Keep old and new versions from writing concurrently.

1. **Back up the originals.** Run `factory storage backup` and verify the returned paths and ticket counts. Snapshots live under `backups/` in the storage root. Check each backup if there are multiple sources. An uninitialized project has no state to back up.
2. **Choose one migration.** Run `factory storage migrate` for legacy data in the main checkout alone. If linked worktrees are reported, verify each source, pending ticket, and backup before using `factory storage migrate --include-worktrees`.
3. **Verify before resuming.** Run `factory storage status` again to verify the provider, project ID, and directory. Compare `factory status` with the original tickets. Back up again. Repeating migration does not replay tickets.

Conflicting ticket or evidence IDs, active locks, links, damaged events, or source changes during migration stop the operation. Retain originals and backups and investigate the source. Storage is local and there is no automatic restore command.

During backup or migration, the factory clears a legacy recovery marker if the corresponding coordinator lock is already gone and the recovery process has exited. Active locks and locks whose ownership cannot be verified still block the operation.

<a id="board"></a>

## Find other projects and historical group activity

- Run `factory web` or `factory web --all` from any directory to view all registered projects in the [console and monitoring dashboard](operations.en.md#web). The service uses `--state-dir`, then `FACTORY_HOME`, then `~/.factory`. It ignores project configuration and Git pointers in the launch directory. For a custom `storage.path`, run `factory --state-dir /absolute/path web` to see projects registered there.
- Current tickets are grouped by project, provider, repository and Issue number, preferring the scheduler's linked candidate. Earlier planning records, superseded holds and failures, and delivered candidates remain in history. Unpublished local requirements stay separate. The queue, raw events and retrospective metrics are unchanged.
- Retaining the store keeps history available even if a checkout is removed. Legacy projects appear in cross-project totals only after migration. Run `factory web --current` at the project root to view a legacy queue.
- Use `factory metrics --all --hours 48` and `factory retro --all` for aggregate metrics and retrospectives. See [interpreting metrics](evolution.en.md#metrics) for comparisons across time windows.
- `factory storage import-room <directory>` imports redacted summaries of older group receipts. Native Orca activity appears separately from full tickets. Missing dates are estimated from file modification time. Duration and usage remain unknown.
