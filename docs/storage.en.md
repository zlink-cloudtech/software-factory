# Storage reference

<a href="storage.md">简体中文</a> · <a href="storage.en.md">English</a>

Storage state is separate from Git: Git tracks code and history, while factory state lives outside the repository. Do not place the state directory inside the repository, commit secrets, or treat the state database as a Git branch or version-control replacement.

## State directory and precedence

New installs use Node 22.13+ built-in SQLite. The default database is `~/.factory/projects/<uuid>/state.db`, with `runs/`, `issues/`, and `activity.jsonl` siblings for the project executions. Worktrees sharing the same Git common directory share one UUID; another clone does not reuse an old queue.

Location precedence: global `--state-dir <绝对路径>` first, then `FACTORY_HOME`, then `storage.path` in the main worktree `.factory/local.json` (supports `~/`), and finally `~/.factory`. Use `factory storage status` to inspect the current location.

## Commands

| Command | Purpose |
|---|---|
| `factory storage status` | Show the current state storage location and project registration |
| `factory storage migrate` | Explicitly copy and validate old state, then switch while retaining the originals; never run old and new versions together |
| `factory storage backup` | Capture a complete snapshot of SQLite and runtime artifacts under the current home `backups/` |
| `factory storage import-room <目录>` | Import redacted summaries from an old receipt directory |

`factory web --all` shows all registered projects under the same local storage root. `factory metrics --all --hours 48` and `factory retro --all` aggregate stage metrics and retrospectives across that root. Native Orca group activity is listed separately, never as a complete ticket, with token usage marked unknown.

## Compatibility and recovery boundary

The original `.factory/state` remains readable and writable. `factory storage migrate` copies and validates before switching and keeps the original directory for checking. Old and new versions must not run simultaneously. Only local SQLite storage and the commands above are provided; there is no PostgreSQL, cloud storage, or automatic recovery.
