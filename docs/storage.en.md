# Storage reference

<a href="storage.md">简体中文</a> · <a href="storage.en.md">English</a>

Git tracks project code and reviewed documentation. Tickets, approval receipts, logs and backups may contain sensitive material. Keep them in a private local directory and out of commits.

## State directory and precedence

New installs use Node 22.13+ built-in SQLite. The default database is `~/.factory/projects/<uuid>/state.db`, with `runs/`, `issues/`, and `activity.jsonl` siblings for the project executions. Worktrees sharing the same Git common directory share one UUID; another clone does not reuse an old queue.

Location precedence: global `--state-dir <absolute-path>` first, then `FACTORY_HOME`, then `storage.path` in the main worktree `.factory/local.json` (supports `~/`), and finally `~/.factory`. Use `factory storage status` to inspect the current location.

Before registration, the main worktree's local configuration can include the following settings.

~~~json
{"storage":{"provider":"sqlite","path":"~/factory-data"}}
~~~

The first write or migration records the UUID and location in `factory-storage.json` in the common Git directory, outside commits. Subsequent runs remember this location. A conflicting location stops the command to avoid splitting the queue. After deleting a checkout, use `--all` with the original storage root to inspect registered history. Retain the storage root and backups.

## Commands

| Command | Purpose |
|---|---|
| `factory storage status` | Show the current state storage location and project registration |
| `factory storage migrate` | Explicitly copy and validate old state, then switch while retaining the originals. Never run old and new versions together |
| `factory storage backup` | Capture a complete snapshot of SQLite and runtime artifacts under the current home `backups/` |
| `factory storage import-room <directory>` | Import redacted summaries from an old receipt directory |

`factory web --all` shows all registered projects under the same local storage root. `factory metrics --all --hours 48` and `factory retro --all` aggregate stage metrics and retrospectives across that root. Native Orca group activity is listed separately, never as a complete ticket, with token usage marked unknown.

`factory metrics --days 30` compares the past 30 days with the preceding 30 days. Only reported counters contribute to totals. Each stage's P95 uses individual samples. A missing timestamp on a historical group receipt falls back to the file modification time. Duration stays unknown.

## Compatibility and recovery boundary

Stop all writers and run `factory storage backup` in the main checkout. Check `factory storage status`, run `factory storage migrate`, then back up again. Legacy state in a linked worktree stops automatic registration. Inspect every source and pending ticket, confirm they are trusted, back up, then run `factory storage migrate --include-worktrees`. Conflicting ticket or evidence IDs across sources stop migration so you can reconcile the originals. Active locks, links, damaged events and source changes abort migration. Repeating migration does not replay tickets. Cross-project reports include registered projects only.

The original `.factory/state` remains readable and writable. `factory storage migrate` copies and validates before switching and keeps the original directory for checking. Old and new versions must not run simultaneously. Only local SQLite storage and the commands above are provided. PostgreSQL, cloud storage and automatic recovery are unavailable.
