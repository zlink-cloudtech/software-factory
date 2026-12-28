# Software Factory Operations Manual

> With `pipelines` enabled, `factory run` stops after Issue publication. Follow [the three pipelines](pipelines.en.md) for manual readiness, development and delivery. The single-queue flow below applies to projects without this setting.

Run `factory storage status` to find the `dir` represented by `<state>` below. See [storage and migration](storage.en.md).

Run the commands below from the Git root of the target project. The `standard` team is used by default; roles and default bot names follow `src/contract.mjs` and `teams/standard.json`. For first-time setup and commit steps, see the [README](../README.en.md).

## Build and install

```sh
factory build [orca|codex|dsh] [--team team] [--out path]
factory install <orca|codex|dsh> [--dry-run] [--team team] [--bots] [--takeover]
factory install orca [--team template] [--team-name "display name"] [--bot-prefix prefix] [--project-only] [--dry-run]
factory install orca --team-name MyName --setup [--dry-run]
factory install orca --bots --wait
factory group [--dry-run | --wait | --confirm <digest>] [--foreground]
factory intake --check
factory install dsh [--profile name | --project-only] [--dry-run] [--team team]
factory install codex --activate
factory install orca --activate [--approve fingerprint]
factory update agents [orca|codex|dsh] [--dry-run] [--latest]
factory update agents orca [--team-name name] [--bot-prefix prefix]
factory update agents codex [--activate]
factory init --runner <orca|codex|dsh> [--team team]
factory workflow [--team team]
factory bots [--native]
factory bots --offer [--agent dsh] [--dry-run]
factory add <id> <title> <body> [--after <id,id>] [--kind software|skill|mcp|readme] [--require-human]
factory run [--watch]
factory status
factory approve <id> --head <full candidate SHA> --reason <reason>
factory reject <id> --head <full candidate SHA> --reason <reason>
factory pr open <id>
factory pr sync <id>
factory retry <id>
```

The core `factory` CLI exists only in the factory source and in the distribution archives produced by `npm pack`. `factory build` renders native plugin packages from `teams/<team>.json`, defaulting to all platforms (`orca`, `codex`, `dsh`) into `dist/` under the current directory; you can build a single platform and use `--out` to choose the output directory. Each `dist/<platform>` is only a native plugin package, with no `src/` or `bin/`, and cannot bootstrap itself; every platform plugin reuses the `factory` CLI available from PATH.

`factory install` first builds the target platform in a temporary directory, then installs it into the target project without touching any `dist/`. Platform packages live in `.factory/tools/<platform>/`, the project skill entry point is `.agents/skills/<team>-factory-<platform>/SKILL.md`, and installation records live in `.factory/installs/<platform>.json`. Multiple platforms can coexist. Use `--dry-run` to preview first. The installer preserves an existing non-managed `AGENTS.md`, `orca.yaml`, and `.agents/plugins/marketplace.json`, and refuses to overwrite managed files that were changed locally. Re-run the matching install command to upgrade an adapter.

`standard` contains a coordinator and six roles. `Factory Coordinator` only suggests tickets, tracks progress, and summarizes retrospectives; the operator decides when to enqueue and retry. The other [roles and default names](#native-group-dispatch) are defined by `botMap` in `src/contract.mjs`. Only `build` and `repair` may write files inside their assigned worktree.

| Platform | Installed project content |
| --- | --- |
| `orca` | Project-level `orca.yaml`, seven role definitions (`.factory/tools/orca/bots/<role>/SOUL.md` and `SKILL.md`), and the native sidebar `orca-plugin.json` and `panel/index.html` |
| `codex` | Seven role TOMLs under `.codex/agents/`, project `.agents/plugins/marketplace.json` (kept if it already exists), and `plugin.json`, `.codex-plugin/plugin.json`, and `skills/` under `.factory/tools/codex/` |
| `dsh` | `package.json`, `cordis.patch.yml`, and `skills/<team>-dsh-<role>/` under `.factory/tools/dsh/`; nothing is written to the seven role skills under `.agents/skills/` |

After installing the required adapters, run `factory init --runner codex`, `factory init --runner dsh`, or `factory init --runner orca` to generate `.factory/config.json`. Running `init` again fills in `.gitignore` and keeps the existing configuration.

### Updating the project

After upgrading the CLI, run the following commands in the target project. The old form `factory update [target]` is equivalent to `factory update agents [target]`.

```sh
factory update agents --dry-run
factory update agents
factory update agents orca --team-name MyName --bot-prefix "MyName Dev"
factory update agents codex --activate
factory update agents dsh
```

When you omit the target, all installed platforms are checked first, and files are written in sequence only once every check passes. If a write fails midway, platforms already updated are not rolled back. The current CLI is used by default. `--latest` temporarily fetches a newer CLI from npmjs without replacing the global installation. `--latest --dry-run` only prints the plan and makes no network requests.

- **Orca** refreshes project files, bound bots' skills, and factory-managed `SOUL.md` files, while keeping `bot.json`, bot IDs, sessions, and groups. When only project files are installed, only the project is updated. `--team-name` or `--bot-prefix` may be added only when `orca` is explicitly specified. Either may be used alone or both together. They only verify the exact native binding of the current project; they cannot rename, rebind, or select historical instances. The example above applies to an installation whose team name is `MyName` and prefix is `MyName Dev`. If the project is not bound, an option is repeated, or a name does not match, the command stops before downloading or writing. For older named teams without fixed IDs, first verify members with `factory bots --native`, then bind the existing bots with `factory install orca --bots --wait`.
- **Codex** refreshes `.codex/agents/` and `.factory/tools/codex/`. Caches of activated plugins are preserved by default. Explicitly specifying `codex --activate` calls Codex after the project update to register the local marketplace and enable the plugin, refreshing the cache. If activation fails, project files have already been updated; verify the marketplace source and retry the same command.
- **DSH** updates `.factory/tools/dsh/` in place and keeps the links and registration of existing profiles. Before updating a linked plugin, the local DSH CLI checks the proposed composition for each linked profile. An older skills-only plugin also gains Agent Presets. Restart DSH and open a new session to use them. Existing sessions keep their composition.

### Enabling natively on the platform

Codex and Orca write project files by default. To also call the local plugin manager, use `factory install codex --activate` or `factory install orca --activate`. Codex registers the project as a local marketplace and installs the plugin. If Orca requires approval, verify the source, permissions, and content, then run `factory install orca --activate --approve <fingerprint>` with the fingerprint it provides. The old fingerprint becomes invalid when plugin content changes.

#### DSH presets and skills

Run `factory install dsh` at the project root. The default command registers a local plugin in the DSH `web` profile only. Keep `.factory/tools/dsh` in place for both the presets and the skills. Restart DSH Web and open a new session. Built-in presets and the default model stay unchanged. Factory skills mount only inside factory presets.

Start a new DSH Web session and select the **Software Factory · standard** Agent Preset (default team, ID `software-factory.standard`). For example, ask the coordinator to delegate product and technical planning separately and summarize the differences. It delegates to `spec`, `tech`, `build`, `review` and `repair` through the native `subagent` tool’s `agent_preset` field. You can also select each role manually. Only a human can select `approve` on demand to assemble evidence. It has no approval authority. Turn on Team in the session for the DSH shared task board. The plugin registers role skills and presets together and preserves your default preset, model and permission settings.

Children share the current workspace. Authorize implementation or repair only in an assigned isolated worktree. Other role presets add no file-writing or shell tools. Manually selecting a preset does not enforce read-only access. Host plugins may provide additional tools, so check the effective DSH session permissions. For delivery, `factory start` continues to schedule `dsh headless` and enforce machine gates. The Team board does not trigger commits or merges.

#### Headless, updates and removal

Run `factory install dsh --profile headless` separately to register the plugin only in `headless`. This entry point keeps per-role scheduling and the default model. It has no preset selection flag. With a model configured, try a read-only role from the project root.

```sh
dsh headless --json --permission-mode read-only --approval-policy never 'Load standard-dsh-spec and list questions to clarify before exporting a report'
```

- Preview project changes with `factory install dsh --dry-run`. The preview does not call DSH. Use `--project-only` to deploy project files without creating new links. Existing links remain protected.
- Use `factory update agents dsh` to upgrade the linked plugin in place and preserve registration. If several profiles share this directory, update them together before installing another profile. Open new sessions after the update.
- Factory checks managed files and the effective DSH configuration before writing. Back up edits, then inspect `dsh --profile web --dump-config` locally for duplicate preset names, duplicate IDs or disabled entries. Restore the managed files and links or choose a separate profile. Keep the full configuration out of public issues.
- To remove a registration, run `dsh plugin --profile web remove software-factory-standard-dsh` or `dsh plugin --profile headless remove software-factory-standard-dsh`. Keep the directory while any other profile uses it. Replace `standard` with the team ID for a custom team.

The `.factory/tools/codex` directory generated by `factory install codex` is a native Codex plugin directory; users enable it from the Codex native plugin marketplace.

`factory install orca` generates the native sidebar `orca-plugin.json` and `panel/index.html`. After installation, run `orca plugin install ./.factory/tools/orca` in the project and approve the fingerprint to enable the static roles and workflow sidebar. The sidebar only shows role and workflow references; use `factory web` for the live board.

<a id="orca-run"></a>
## Running tickets with Orca

`factory install orca` generates the project-level Orca configuration, seven role definitions, and native sidebar. The seven roles' `SOUL.md` and `SKILL.md` files live in `.factory/tools/orca/bots/<role>/`; project-level `orca.yaml` provides the launch commands and `orca-plugin.json` the static sidebar. Installation writes only inside the project by default, does not require pre-created native bots, and does not modify `HOME`.

Just run `factory run --watch` in a regular terminal. A separate `factory run` process executes the queue. The default runner is set by `runner`, and `runners` overrides it per role. Any role using `orca` requires a named active instance, seven distinct bound bot IDs, and the matching local native group. If verification fails, no ticket is claimed and nothing is rerouted to a direct chat.

### Submitting and tracking requirements in a group

A new room defaults to its own Coordinator. Send plain text in the main group conversation without a mention. If an older group routes to Approver, explicitly mention the team's Coordinator. Mention other roles for advice. Look for a ticket ID and state from the factory. A suggestion alone does not queue a ticket.

| Owner action | Example message | Expected result |
|---|---|---|
| Submit | `factory CLI需要支持查看版本` | One `ORCA-…` ID, type, entry and queue state. For an ambiguous request, use the code from the summary in the very next message, e.g. `确认提交 ABCD1234`, within 24 hours. |
| Clarify | Reply in your own words, one answer per line or bullet. Review the preview and reply `ok` or 确认. | Answers map in order to the remaining questions. Confirm immediately after the preview within 15 minutes, or cancel. Choose the ticket first if several are waiting. To skip ahead, use `ORCA-0123456789abcdef R1 Q2 保留原输出`. |
| Check progress | `查进度 ORCA-0123456789abcdef` or `查进度 #31` | Look up the stage, next action and known PR by ticket or linked Issue. Answer CLI tickets through their original channel. |
| Recover | `查进度` | Provide an ID when prompted. If the receipt is uncertain, check `factory status` before resending. Queued tickets wait for the service if it is offline. |

Use `factory group --dry-run` to check `reply.current` and `reply.expectedName`. Updates preserve existing choices. Open the target group and choose its Coordinator in **Replies** by the composer, or verify the preview and run `factory group --confirm <digest>` with that group open. On macOS, if background menus are unavailable, the owner can append `--foreground` to allow foreground input. Unlock the screen or resolve UI errors before refreshing the preview. Check that `reply.status` is `ready`. Roster verification alone only confirms membership.

Configure the [three pipelines](pipelines.en.md) on the trusted base branch. Refresh bound bots and check the entry point before starting the planning watcher.

```sh
factory update agents orca
factory intake --check
factory planning run --watch
```

If the service runs in another checkout, set `orcaIntakeRoot` to its absolute path in the installation project's `.factory/local.json`. Both checkouts must bind the same repository and seven role IDs. Keep machine paths out of version control. The planning service sends questions and Issue notifications back to the original room. Readiness still requires a human.

Only the Coordinator should use `factory intake --message <UUID>` with the current native wake envelope. The first version accepts active text messages from the local owner addressed to a single Coordinator in the bound main room. Images, threads, forwarded events and bot answers are unsupported. Keep credentials out of group chat. Progress notifications verify the original message and one-time schedule. For both on-time and delayed runs, any Orca scheduling footer must match the scheduled time. If a notification is missing or fails verification, send `status <ticket ID>` in the original room to avoid duplicate submissions. Queries show factory records. Cross-check the repository after someone closes an Issue or merges a PR manually.

### Project team instances

For an existing six-bot Orca installation, keep its original identities and create a separate seven-bot team with `factory install orca --setup --team-name Next --bot-prefix Next`. Use an unused name and prefix. An in-place refresh cannot establish the identity of the additional Tech Planner. Always verify with `factory bots --native` and `factory group --dry-run`.

`--team` selects a team template, `--team-name` sets the instance display name, and `--bot-prefix` sets the native bot name prefix for the instance. The three are separate: `--team` only selects the template, while the other two determine the native names of this project. The default team is Factory Team, with seven roles: `Factory Coordinator`, `Factory Planner`, `Factory Tech Planner`, `Factory Builder`, `Factory Inspector`, `Factory Fixer`, `Factory Approver`. `--team-name MyName` yields MyName Team and seven MyName roles; `--bot-prefix` alone overrides the role prefix. For example:

```sh
factory install orca --team standard --team-name "Payments 工厂" --bot-prefix Payments
```

This generates an independent project team whose native names are `Payments Coordinator`, `Payments Planner`, `Payments Tech Planner`, `Payments Builder`, `Payments Inspector`, `Payments Fixer`, `Payments Approver`, replacing `Factory` in the default template with `Payments`. A first install only generates an Orca team plan; bots not yet registered report `pending`. A normal install does not send cards in Orca chat; registration of new bots goes through `--setup` (or the optional card-sending method described below). The active instance is saved in `.factory/installs/orca.json`; the legacy `orcaBots` mapping is replaced by instance routing and no longer takes effect. Only one instance can be active in a project at a time; a group with the same name but different members is left untouched, and old bots remain unchanged.

Run `factory workflow` to view the current team template's stages and role-to-bot mapping. Use `factory bots --native` to verify native identities and paused state, and `factory bots` to verify managed skills and identity files.

### Preparing native bots

Run `factory install orca --team-name MyName --setup` in a regular terminal to start; no existing bots or chat sessions are required. Add `--dry-run` to only preview the seven role names, purposes, and group name without accessing Orca. `--setup` cannot be combined with `--takeover`, `--wait`, `--bots`, or `--project-only`.

- **New team** The factory first inspects the local roster. On macOS, if Orca accessibility can identify the blank form, the factory pre-fills names and purposes. The owner selects Agent and clicks **Create bot**. When the screen is locked or controls cannot be identified, follow the terminal prompt to create them via **Bots → + → New bot → Start from scratch**. The terminal waits for the new IDs; press Ctrl+C to exit.
- **Bots with the same name or early exit** Unbound bots with the same name stop the guide. To keep them for another team, use a new prefix. To use these bots, verify the seven names, add any missing roles, then run `factory install orca --team-name MyName --bots --wait` with the same team name and prefix. `--bots --wait` only waits for the seven native bots to be ready; if the group chat is not yet synced, the command exits with code 1 and `group.status` in the output is `pending`; follow `group.next` and retry.
- **Optional creation cards** If bots already exist, install the project files first, then run `factory bots --offer --agent dsh` from that bot's chat. This command sends seven creation cards to the owner. Add `--dry-run` for a pre-check only. If cards were already sent, handle them first to avoid duplicate creation.

### Binding, group sync, and upgrades

Both `--setup` and `--bots --wait` verify seven unique IDs, install skills, then try to sync the native group. Both keep the existing `SOUL.md`. A normal `factory install orca` can upgrade a bound instance and sync the group. `--project-only` skips native sync.

Automatic group creation targets macOS Orca 1.4.321 and requires an unlocked screen, accessibility permission, and a visible Bots sidebar. Use `factory group --dry-run` to verify the group name and seven member IDs read-only via sqlite3; after manually creating a group chat, use it to verify the name and members. If the group is missing, create it with `factory group` or manually pick the seven members under Bots → + → New group. If the default group name does not exist, the factory recognizes the unique manual group containing only the same seven local IDs, reuses its actual name, and returns `expectedName`. A conflicting name or multiple candidate groups stops the sync. While the screen is locked, auto group creation does not click the UI: `factory group --wait` only probes read-only and waits for the screen to unlock before verifying and creating at most once; press Ctrl+C to stop waiting. A failed creation is not retried; when the group state is uncertain, verify the native group first and then proceed.

The Project association in Orca settings and the project installation record are independent: they are stored separately, and changing either association does not automatically change the other record.

Use `--takeover` only when you explicitly intend to replace bot identities. It backs up the original `SOUL.md` to `.<team>-factory-SOUL.<sha256>.bak` in the same directory and keeps IDs, group chats, models, and `bot.json`. At startup, if a bot with the same name has changed ID, `factory bots --native` shows `id-mismatch` and the runner stops before claiming tickets.

Multiple teams can coexist, but each project enables one instance at a time. Stop the watcher, switch back to a registered team with `--team-name` and `--bots --wait`, then restart.

### Native group dispatch

Before starting, verify `factory bots --native` and `factory group --dry-run` at the project root. Confirm that each bot has an owner Home, a fixed group member session, and the required local automation permissions. The engine only auto-dispatches `spec`, `tech`, `build`, `repair`, and `review`.

| Role ID | Responsibility | Bot (default prefix) |
| --- | --- | --- |
| `spec` | Product planning | `Factory Planner` |
| `tech` | Technical planning | `Factory Tech Planner` |
| `build`, `repair` | Development and repair | `Factory Builder`, `Factory Fixer` |
| `review` | Read-only review (evidence only) | `Factory Inspector` |
| `approve` | Summarizes evidence on request, no automatic flow | `Factory Approver` |

1. The factory only asks the owner Home of the corresponding bot to schedule a one-shot automation for its own group seat (`--runs-in chat:<memberSessionId> --once`). Home does not execute tickets. During Home and automation, changing SOUL, configuration, or memory yourself, and delegation, are forbidden.
2. A native group message activates the role with a pointer to a local temporary assignment file. Parallel tickets may share the same role session, so verify ticket, round, role, permission, and assigned worktree each time. If the file is missing, stop and report. Execute only in that worktree; actual permissions are enforced by Orca, and this is only for trusted projects.
3. Roles reply directly in the group with their final answer, without @-mentioning other members and without copying knowledge base text, temporary assignments, or sensitive material. The `review` reply is only evidence and does not decide flow; the factory reads the receipt of this group message.

If scheduling fails, times out, or the receipt is unclear, first compare `<state>/runs/<id>/<attempt>/room.jsonl`, Orca native automation records, and native group messages. Confirm the old schedule will not run again, the bot is stopped, and the worktree state has been checked before deciding whether to retry, to avoid duplicate dispatch.

## Configuration and permissions

Shared configuration lives in `.factory/config.json`. Local paths and model choices can go in the ignored `.factory/local.json`. Local configuration overrides shared configuration by top-level key; when overriding `knowledge`, provide the full array. Restart the long-running process after changing configuration.

| Field | Initial value | Purpose |
| --- | --- | --- |
| `team` / `baseBranch` | `standard` / branch at initialization | Select the team and local integration branch |
| `runner` / `runners` | `codex` / unset | Default runner and per-role runner overrides |
| `workspaceProvider` | unset | Worktree provider, either `orca` or `git` |
| `concurrency` / `maxRepairs` | 2 / 1 | Parallel ticket count 1–64; repair budget per ticket attempt 0–50 |
| `pollMs` | 1000 | Polling interval while resident, in milliseconds |
| `check` | `["npm","test"]` | Command and argument array, launched directly. Run once each after candidate and integration static checks pass |
| `checkEnv` | `[]` | Extra environment variable names allowed for check processes |
| `checkTimeoutMs` / `agentTimeoutMs` | 300000 / 1800000 | Limits for one check run and one role execution, respectively |
| `protectedPaths` | `[".github/",".env*"]` | Project-added protected paths. The engine always protects `.factory/` and `.gitmodules`, and blocks deletion and type changes |
| `docs` | `{"languages":["en"],"primary":"en"}` | [Documentation language](#documentation-language) and translation pairing |
| `merge` | `{"mode":"risk-based","maxDiffLines":400,"humanPaths":[".github/","package.json","package-lock.json","migrations/"]}` | Merge gate; see [Merge gate and human approval](#merge-gate-and-human-approval) |
| `delivery` | `{"mode":"local"}` | Delivery method after integration; see [Delivery methods](#delivery-methods) |

Check processes inherit only the existing `PATH`, `HOME`, `TMPDIR`, `TMP`, `TEMP`, `LANG`, `LC_ALL`, `LC_CTYPE`, `SystemRoot`, `USERPROFILE`, and `PATHEXT`. When tests depend on Java, add `"checkEnv": ["JAVA_HOME"]`. The allowlist only constrains check commands; role processes still inherit the launch environment.

**The trust boundary is the local OS account and execution environment.** Even with full human approval enabled, `check` may run scripts and code from the candidate worktree before approval. A worktree only isolates Git files; terminal confirmation and worker process markers cannot defend against malicious processes under the same account. Run only in trusted projects and isolate sensitive credentials. Use `protectedPaths` to protect key tests, scripts, and configuration, or have a trusted external program perform independent checks.

### Merge gate and human approval

`review` performs a read-only review after candidate checks pass. `Factory Approver` keeps the `approve` role ID and is only used to assemble evidence on request. No model reply can trigger repair, release, or blocking. Only when candidate machine checks fail and budget remains is `repair` triggered. Bots must not run `factory approve` or `factory reject`, read or write approval receipts, modify ticket states, or modify their own rules.

The top-level `merge` object in `.factory/config.json` determines which candidates automatically enter the merge queue:

```json
{
  "team": "standard",
  "merge": {
    "mode": "risk-based",
    "maxDiffLines": 400,
    "humanPaths": [".github/", "package.json", "package-lock.json", "migrations/"]
  }
}
```

- `risk-based` (the default) escalates to a human when a file matches `humanPaths` or the sum of added and deleted lines is strictly greater than `maxDiffLines`. `manual` escalates everything; `auto` skips the path and line thresholds above.
- Differences whose line count cannot be computed, such as binary content, and tickets created with `factory add ... --require-human` always go to a human, in every mode. Title and body do not change the policy.
- `humanPaths` uses repository-relative paths: files match exactly, and directories ending in `/` match by prefix; wildcards are not supported. Both `humanPaths` and `protectedPaths` are normalized to Unicode NFC and compared case-insensitively.
- Protection rules take precedence. For example, the default `.github/` appears in both lists, so changes go directly to `held`. Deletion, file type changes, or changes to protected paths cannot be released by human approval.

Tickets awaiting review do not occupy a development concurrency slot. Handle them from the project root as follows.

1. Run `factory status` and find the ticket in the JSON whose `id` matches and whose `state` is `needs-human`. Record `attempt`, `base`, the full `head`, and `merge.reasons`. Use the ticket's candidate `head`, not the HEAD of the currently checked-out branch.
2. Substitute the actual commits into `git diff <base> <head>` and personally verify scope and risk. Open `<state>/runs/<id>/<attempt>/policy.json`, read `<round>-check.json` and `<round>-review.json` in the same directory according to its `round`, and verify acceptance criteria, check results, and review concerns item by item. The CLI does not judge content correctness for you.
3. In an interactive local terminal, choose `factory approve` or `factory reject` from the list above, specifying `--head` (full 40- or 64-character lowercase commit ID) and `--reason` (non-empty single-line reason, at most 2000 characters). Type back the action, ticket ID, and first 12 characters of the commit verbatim at the prompt, e.g. `approve T-1 0123456789ab`. Any other input cancels. Both stdin and stderr must be connected to a TTY. The web board is read-only; the `--approve` fingerprint used by Orca installation is unrelated to tickets.
4. On approval, the engine verifies the attempt, candidate branch, check and review record digests, and configuration. On success the ticket enters `merge-queued` and is integrated serially by `factory run` or the resident process. On rejection it enters `rejected`. Each human decision is archived in `human.json` for that attempt, containing the local username, action, commit, reason, and time; never put secrets in the reason.

The engine merges in an independent worktree on the latest base, then re-checks risk and protection rules, runs the integration check, and re-verifies the base and the basis for queueing. On success, the destination depends on `delivery.mode`: `local` fast-forwards the local branch only; `pull-request` does not fast-forward locally and instead enters `pr-ready`, see [Delivery methods](#delivery-methods).

### Approval advice

Advice estimates the probability (0 to 1) that a change needs expert review. It cannot approve or reject a ticket, change queue order, trigger a merge, or replace human confirmation.

This repository uses the following configuration for manual requests. Set the top-level `approval` object in `.factory/config.json` or `.factory/local.json`. Without it, the factory makes no advice requests.

```json
{
  "approval": { "provider": "decisionsApi", "model": "typesafe/jev-1.13", "auto": false }
}
```

Run `factory advise T-1` only for tickets in `needs-human`. With `"auto": true`, the engine also requests advice once before the candidate enters `needs-human`. **Requests may incur charges.**

| Provider | Model | Key variable | Endpoint |
| --- | --- | --- | --- |
| `decisionsApi` | `typesafe/jev-1.13` | `DECISIONS_API_KEY` | `POST https://decisions-api.dev/v1/systemone` |
| `systemOne` (legacy) | `jev` | `SYSTEM_ONE_API_KEY` | `POST https://system-one.dev/v1/systemone` |

Before startup, use a secret manager to set the selected provider’s key. Keep it out of project files, shell history, and bot prompts. The factory never shares keys with bots, swaps keys between providers, or falls back to another provider.

Only the model name, a fixed question, line and file counts, binary and risk flags, check success, and the human review mode leave the factory. Source code, paths, ticket content, and review text stay local.

Choose a model that supports `noul`. Each provider has its own response format.

- [Decisions API](https://decisions-api.dev/docs) requires a numeric `code` of `0`. The factory reads the model from `data.result.model` and the probability from `data.result.answers.escalate.noul`. See the [quickstart](https://decisions-api.dev/docs/quickstart?model=typesafe%2Fjev-1.13).
- [System One](https://docs.system-one.dev/en/docs/api) returns `model` and `answers.escalate.noul` directly at the root.

The read-only dashboard shows the advice. Each attempt stores a receipt in `<state>/runs/<id>/<attempt>/approval-advice.json`. The factory also reads legacy `system-one.json` receipts. It reuses a successful receipt when the candidate, policy digest, provider, and requested model match.

- **Success** — The receipt shows the requested model (`requestedModel`) and the model name returned by the service (`model`). If the names differ, `status` remains `ok`. The response does not confirm the requested version.
- **Failure** — A missing key, timeout, service error, or invalid response sets `status` to `unavailable`. Human confirmation stays pending. You can retry manually.

For example, the acceptance test requested `typesafe/jev-1.13` and the service reported `typesafe/jev-1.13-20260917`. The version suffix may change on later calls.

### Delivery methods

The top-level `delivery` object in `.factory/config.json` determines how delivery happens after the integration check passes. The default `{"mode":"local"}` fast-forwards the local base branch only and never pushes automatically. The factory repository itself explicitly enables `pull-request`:

```json
{
  "team": "standard",
  "delivery": { "mode": "pull-request", "autoMerge": true }
}
```

Under `pull-request`, direct fast-forward is forbidden even when `merge.mode` is `auto` or the candidate has been approved by a human. After the integration check passes, the ticket enters `pr-ready`; the original candidate commit remains unchanged and the local base does not move.

`pull-request` mode uses GitHub as the sole publication target; the local machine must not override the project to `local` or switch the base:
- The remote `origin` must be the single GitHub repository URL over HTTPS or SSH, with fetch and push pointing to the same repository; the local `gh` must be logged in.
- The factory does not detect private repository contents and will not automatically attach a separate private repository to a public upstream. The operator first verifies the publication target and the `git` authorship before running `factory pr open <ID>`.

1. A trusted operator runs `factory pr open <ID>` from the project root to upload the ticket's independent branch and create or reuse an exactly matching PR, then the ticket enters `pr-open`. Only the original candidate (a single final commit after repairs) and its existing history are uploaded; temporary integration commits are not pushed.
2. Multiple candidates awaiting delivery may share the same base, and unmerged candidates never stack on one another. If the remote base has advanced, first run `git pull --ff-only` locally, then retry `factory pr open <ID>`, which moves the ticket back to `merge-queued`; next run `factory run` to re-integrate on the latest base, and run `factory pr open <ID>` again when it finishes.
3. After a PR is opened the base may keep changing. We recommend GitHub rulesets that require pull requests and passing CI checks against the latest base. The ticket is bound to the original candidate SHA: do not use GitHub's "Update branch", add commits, or rebase. When re-integration is needed and the candidate SHA still matches, close the old PR and run `factory pr sync <ID>` to mark it `rejected`, then create a new ticket from the new base. If the candidate SHA has changed, verification aborts and dependents remain blocked; maintainers must inspect the remote history.
4. Review and merging on GitHub are independent and do not equate to local `factory approve`. The factory can merge only PRs that meet the automatic merge requirements below.
5. After the PR is merged, run `git pull --ff-only` locally, then `factory pr sync <ID>`. The command checks the PR head SHA and requires the merge result SHA returned by GitHub to already be in the local base (they need not be equal), and also checks the target branch and merge state; the ticket becomes `merged` and its dependents resume only after all checks pass. If the PR was closed without merging, the ticket becomes `rejected`; while not yet merged, dependents are not released.

The GitHub repository's `origin` is the sole publication target; local `approve`/`reject` only decide whether a candidate may enter `merge-queued` and never trigger pushes or PRs. When releasing the factory repository itself, a version tag may only be placed on the merge result of a PR merged into `main`; `release` verifies that association.

#### Automatic merging for low-risk PRs

This repository sets `"autoMerge": true` under `delivery`. Other projects default to off. This setting is available only in `pull-request` mode. Local overrides cannot enable it on their own or weaken checks, protected paths, documentation languages or merge policy while it is enabled.

After an operator runs `factory pr open <ID>`, the engine tries to merge tickets that did not require human approval. The next idle `factory run` checks again. When idle, `factory run --watch` checks each ticket at most once a minute. Candidates that required a human decision still need a manual merge on GitHub after local approval. The scheduler does not manage PRs created outside the ticket workflow.

The PR must be mergeable, in the same repository, at the same candidate commit and unchanged base, and out of draft. Effective GitHub rulesets must require PRs and checks against the latest base, with no bypass actors or additional approval requirements. Each required check must succeed under its specified app. Pending checks, missing evidence or uncertainty leave the ticket in `pr-open`. After a remote merge, update the local base and run `factory pr sync <ID>`.

### Documentation language

`factory init` sets new projects to English only. Older projects that omit `docs` also use English only. This repository uses Chinese as its primary language and English for translations. Conversation language, runner, and list order do not determine the primary language.

Set the top-level `docs` object in `.factory/config.json`. The table below shows the complete form of the object. When overriding in `.factory/local.json`, the whole object must also be provided.

| Goal | `docs` value | Primary and translations |
|---|---|---|
| Chinese only | `{"languages":["zh"],"primary":"zh"}` | Chinese `guide.md` |
| English primary | `{"languages":["en","zh"],"primary":"en"}` | English `guide.md`, Chinese `guide.zh.md` |
| Chinese primary | `{"languages":["en","zh"],"primary":"zh"}` | Chinese `guide.md`, English `guide.en.md` |
| Add French | `{"languages":["en","zh","fr"],"primary":"zh"}` | Chinese `guide.md`, English `guide.en.md`, French `guide.fr.md` |

`languages` must be a non-empty list. Tags must not repeat after lowercasing, and `primary` must be in the list. The primary document has no language suffix. Each translation is translated from the primary document and uses `X.<language>.md` in the same directory. Before switching the primary language, arrange migration of the primary document and translations and fix inbound links. Changing the configuration does not translate, rename, or delete existing files.

#### Check pairing

Run `factory docs check` from the project root. The command is read-only and needs no `--dry-run`. In the output JSON, `policy` is the effective configuration, `files` is the number of checked files, and `ok` is the check result. On pairing failure the exit code is 1; fix according to the paths and messages in `issues` and retry. Fix invalid configuration first.

- **Full check** covers the root `README.md`, Markdown under `docs/`, and under `proposed/`, `implemented/`, `rejected/` in `.agents/notes/`. It skips `AGENTS.md`, archives, and temporary evidence. Enabling a new language shows the missing translations for existing primary documents.
- **File names** use uppercase `README`, lowercase `.md`, and lowercase language suffixes. The checker recognizes configured languages plus `en` and `zh`. The full check ignores existing files with a primary-language suffix or with unenabled English/Chinese translations. Tickets that add or modify such files report an error.
- **Ticket check** runs in the candidate and integration stages, reading the Git versions and paired files touched by this change. `--kind readme` also checks subdirectory READMEs touched by this change. When the primary document has substantive changes, all enabled translations must be synced in the same ticket. Change comparison ignores blank lines and trailing whitespace, so adding trailing spaces to a translation cannot pass the check. Fixing a translation alone is allowed. If the check fails, first handle `docs.issues` in the stage record; the project check for this round does not run.
- **Verification boundary** covers whether primary documents and translations both exist, are non-empty, and have matching Markdown heading levels, list types and counts, table shapes, code, and links. The checker does not judge the actual writing language. Independent reviewers verify facts, terminology, translation meaning, link reachability, and anchors, but only provide evidence and suggestions and do not decide flow.

#### Note lifecycle and references

`factory docs init --dry-run` previews missing paths. Omit the flag to create four state directories with six categories each. Existing files are preserved. Templates are available in English and Chinese. Check `unsupported` for languages that require manual authoring. Migrate existing documents before changing the primary language.

`factory docs check` also reports `notes`, `archives` and `references`. Counts can overlap. It checks the note layout and status, frozen contents and [local references](documentation.en.md). Run `factory docs check --base <sha>` with the full base commit to catch stale translations and changes to historical records. CI uses the PR base or the previous main commit. An independent reviewer still checks meaning and ownership.

Move a proposal and all translations together on a maintenance branch. Update sections and incoming links. For a retired, committed decision, preview `factory docs archive <path> --dry-run` with the primary path relative to the repository root, then omit the flag. This writes an archive date, moves the group and records digests in `.agents/notes/archive-lock.json`. Submit the entire change in one PR. Workers cannot use the archive command. The normal ticket gate still blocks file deletions.

### Runner selection

`runner` sets the default, which can be `codex`, `dsh`, `orca`, or `command`. `runners` overrides it per role. Example:

```json
{
  "runner": "codex",
  "runners": { "spec": "dsh", "repair": "dsh" },
  "dshPatches": { "spec": "spec.patch.yaml", "repair": "repair.patch.yaml" }
}
```

The `dsh` runner uses the user's local DSH default model; distributions no longer bundle model patches. `dshPatches` is an optional per-role patch path resolved relative to the project root; when unset, the user's default model is used. `workspaceProvider` accepts `orca` or `git`; by default, a `runner` set to `orca` uses `orca worktree`, and other headless runners use `git worktree`.

All four specification phases use read-only access, including `spec-fix`. The runner receives `FACTORY_SPEC_PHASE` and `TYPE` on the first line of its prompt. Use the JSON contract in that prompt. The write permissions below apply only during code delivery.

Codex and DSH use read-only permission for `spec`, `review`, and `approve`, and workspace write permission for `build` and `repair`. To integrate other agents, configure `"runner": "command"` and `"command": ["my-agent", "--stdio"]`. The program reads the prompt from stdin, returns the final result on stdout, enforces `FACTORY_PERMISSION` permissions itself, and distinguishes roles by `FACTORY_ROLE`. Evidence text returned by `review` is not a verdict; `PASS`, `FAIL`, or other model text never triggers flow.

## Product and architecture knowledge base example

`factory context "query"` only reads local files, with no model calls, and prints sourced summaries and gaps. `factory run` searches by ticket title and body. Each `root` can scan relevant Markdown outside its entry; limit the root to material you are authorized to use.

The following is an optional generic product and architecture knowledge base example, applicable to any project. L0 is the cross-system overview, L1 subsystem boundaries, and L2 implementation details; unbuilt levels may keep `required: false` or stay unregistered.

```json
{
  "knowledge": [
    { "kind": "product", "root": "docs/product", "entry": "index.md", "required": true },
    { "kind": "architecture", "root": "docs/architecture", "entry": "README.md", "required": true },
    { "kind": "architecture", "root": "docs/architecture/modules", "entry": "README.md", "required": false }
  ]
}
```

Product repositories record requirements, scope, and acceptance boundaries; architecture repositories maintain the overview and module material. `root` is an absolute path or a path relative to the target project; `entry` is a repository-relative Markdown path, avoiding symlinks and `..`. When a root with `required: true` is missing, unreadable, or empty, `run` refuses to start, and each role also rechecks before execution. An available entry does not mean the content is complete; first check actual references with `factory context`. Integrate only material you are authorized to use.

## Continuous operation and recovery

Before starting, confirm the worktree is clean, the current branch matches `baseBranch`, and no merge or rebase is in progress. Run only one coordinator per project.

```sh
factory run --watch
```

Check progress from another terminal in the same project.

```sh
factory status
factory web --port 4317
```

The board listens on `127.0.0.1` only; port `0` auto-assigns a port. `/` is the page and `/api/board` is read-only JSON. The board hides bodies and raw logs but shows titles, so never put credentials in tickets. Stop the two foreground processes with Ctrl+C.

A one-shot `factory run` handles currently executable tickets and exits. The exit code is 1 when there are `held`, `failed`, or `needs-human` tickets; `rejected`, `pr-ready`, or `pr-open` alone does not cause a non-zero exit (`pr-ready`/`pr-open` only print next steps). SIGINT and SIGTERM produce exit codes 130 and 143, respectively. `--after` may only reference enqueued tickets; separate multiple IDs with commas. Tasks whose dependencies are unmerged stay `queued`.

| State | Recovery |
| --- | --- |
| `needs-clarification` | Run `factory spec show ID` and follow [the clarification procedure](specification.en.md) to answer one question |
| `needs-human` | Follow the [human confirmation steps](#merge-gate-and-human-approval). After restart it still waits for a human decision |
| `merge-queued` | Keep `--watch` running or restart `factory run`. The engine re-verifies the recorded basis for queueing; approved candidates need no re-approval |
| `pr-ready` | `delivery.mode` is `pull-request` and the integration check passed; waiting for the operator to run `factory pr open <ID>` in a terminal. Restarts do not change the state and the base stays unchanged. When the remote base advances, first run `git pull --ff-only`, then retry `factory pr open <ID>` to return to `merge-queued` and re-integrate with `factory run` |
| `pr-open` | The PR was created or reused and is waiting for GitHub review and merge. After merging, run `git pull --ff-only` locally and `factory pr sync <ID>`; dependents are not released while unmerged, and a PR closed without merging becomes `rejected` |
| `rejected` | Terminal; not re-run automatically and cannot `retry`. For delivery still needed, create a new ticket with a new ID and check tasks depending on the old ticket |
| `held` | Check protected paths, repair budget, candidate evidence, base changes, or integration conflicts; fix the cause before retrying |
| `failed` | Check the runner, timeouts, or required material. Inspect stage evidence under `<state>/runs/<id>/<attempt>/` |
| `running` left after a crash | On coordinator restart, check recorded integration commits. If already merged, mark `merged`; otherwise mark `failed`. Nothing is replayed automatically |

`NO_CHANGES` puts a ticket into `held`. If the implementation is empty, check the assigned directory, target files, and ignore rules. If a repair is empty or reverts all delivery, check the previous candidate and check feedback. The engine keeps the scene and existing candidates and does not create an empty commit.

SQLite stores the queue. Legacy projects use `.factory/state/queue/` until migration. Confirm the old process has exited before starting another; do not manually delete locks or rewrite state. When `--watch` exits, development worktrees awaiting review or already queued may remain. A restart recovers the queue but does not automatically take over or clean up old worktrees. Compare the attempt's `workspaces.jsonl` with `git worktree list` or the Orca worktree list; after confirming candidates are handled, no process uses the worktree, and the scene need not be kept, have the original provider clean it up.

`factory retry GW-1` applies only to `held` or `failed`. It starts a new attempt and re-develops in a new branch and worktree; old approvals cannot be reused.

## Automation delivery tickets

`factory add <id> <title> <body> --kind skill|mcp|readme` registers a ticket type validated by artifact; omitting `--kind` means `software`. The type only affects delivery requirements and static evidence checks; stages, permissions, check flow, and the merge gate are unchanged. Examples, evidence requirements, and review points are in [Retrospectives and evolution](evolution.en.md#productivity-branches-and-document-delivery).

Read role handbooks as needed. They are installed under `.factory/tools/<platform>/skills/<name>/SKILL.md`, falling back to the skills bundled with the CLI when missing. See [shared skill definitions](../src/shared-skills.mjs) for the full list.

## Retrospective and extension

`factory retro` prints a report; `factory retro --write` generates retrospective drafts under `.agents/notes/factory/`. Review and commit the new files to avoid pausing the next batch of tickets because the worktree is dirty. Open separate tickets for improvement suggestions, and after independent review promote long-term conclusions into `docs/`, see [Retrospectives and evolution](evolution.en.md).

To add a team, write a team definition modeled on `teams/standard.json`, keeping the coordinator and six model roles. In the factory repository, run `factory build --team billing` to build the example team billing, then in the target repository run `factory install codex --team billing` and `factory init --team billing --runner codex`. Existing projects must explicitly change `team` in configuration.
