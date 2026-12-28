# Software Factory runbook

<a href="operations.md">简体中文</a> · <a href="operations.en.md">English</a>

For a first installation, start with the [README](../README.en.md#getting-started). Run project commands at the Git root of your target repository. See `factory help` for all options.

| Task | Go to |
|---|---|
| Find out why work stopped | [Status and recovery](#continuous-operation-and-recovery) · [Answer specification questions](specification.en.md#clarify) · [Check a development job](pipelines.en.md#recovery) |
| Decide whether to merge | [Human approval](#merge-gate-and-human-approval) · [Advice](#approval-advice) · [Single-queue PRs](#delivery-methods) · [Pipeline delivery](pipelines.en.md#deliver) |
| Install or upgrade roles | [Installation](#build-and-install) · [Updates](#updating-the-project) · [Orca groups](#orca-run) |
| Configure a project | [Permissions](#configuration-and-permissions) · [Runners](#runner-selection) · [Knowledge sources](#product-and-architecture-knowledge-base-example) · [Languages](#documentation-language) |
| Inspect history | [Storage and backups](storage.en.md) · [Retrospectives and acceptance](evolution.en.md) |

## Continuous operation and recovery

**Identify the queue first.** Check `.factory/config.json`. With `pipelines` enabled, `factory status` tracks planning. After Issue publication, use `factory pipeline status` for development jobs. Otherwise, `factory status` tracks the ticket through the merge.

```sh
factory status
factory storage status
```

Find the ticket’s `id`, `state`, and `attempt` in the first result. The second command’s `dir` supplies `<state>` below. For example, the first attempt for `APP-128` records stages in `<state>/runs/APP-128/1/events.jsonl`. If the directory is missing, [check project storage](storage.en.md).

| Ticket state | Next step |
|---|---|
| `queued` | Check capacity, whether all dependencies are `merged`, and whether a process is running the queue |
| `running` | Check the current stage. For an interruption, see restart instructions below |
| `needs-clarification` | [Answer in order](specification.en.md#clarify). The last answer requeues the ticket |
| `planned` or `candidate` | Check Issue authorization or candidate verification in the [pipelines](pipelines.en.md). Avoid duplicate tickets |
| `needs-human` | An operator must [inspect the candidate and decide](#merge-gate-and-human-approval). Restarting preserves the wait |
| `merge-queued` | Keep the watcher running or repeat `factory run` to integrate. No second approval is needed |
| `pr-ready` or `pr-open` | [Open or sync the PR](#delivery-methods). Verify the local base after remote merge |
| `held` | Check for incomplete specification evidence, Issue publication errors, protected paths, exhausted repairs, or integration conflicts |
| `failed` | Read `error.json` and stage records. Check the runner, timeouts, and required sources |
| `rejected` | The ticket is final. If work is still needed, use a new ID and inspect dependencies on the old ID |
| `merged` | Complete. Dependent tickets can proceed |

### Before starting a new single queue

1. **Check the publication target.** Once the specification passes, `gh` publishes a GitHub Issue to `origin` by default. Verify the repository and signed-in account. To skip publication, set `issues` to `{"provider":"none"}` in `.factory/config.json`. The runner may still use the network.
2. **Test the project.** Verify `baseBranch` and run the project tests locally. The default `check` runs `npm test`. Supply other commands as arrays, for example `["go","test","./..."]`. Candidate code can run before approval. Review [permissions and protected paths](#configuration-and-permissions).
3. **Check the starting state.** Review the installation changes and commit shared files, configuration and `.gitignore` according to project conventions. Expect no output from `git status --short` and an empty queue `[]` from `factory status` in a new project.

<a id="single-queue"></a>

### Register a ticket in a single queue

For a new project, [check the single queue settings](#before-starting-a-new-single-queue) first. If a coordinator in Codex or DSH hands you a draft, check for an existing ticket before adding it. As the operator, choose an unused ID and replace the sample text with the agreed details. For projects that schedule work from Issues, use [Issue intake](pipelines.en.md#ready) instead.

```sh
factory add APP-128 "Filter orders by date" \
  "Include both dates in store time. A single day includes every order that day. Clearing dates keeps other filters. Leave exports unchanged." \
  --type feat --require-human
factory status
```

Return the ticket ID to the requester once it appears in the queue. `--require-human` pauses this ticket for approval before merge. If no watcher is running, check other pending work before starting `factory run`. It processes the whole eligible queue.

### Choose how to run

Before starting, check that the branch matches `baseBranch`, the worktree is clean, and no merge or rebase is in progress. Run one queue coordinator per project. The `--after` option accepts a comma-separated list of existing ticket IDs.

- **One batch.** `factory run` exits after processing available tickets. Exit code 1 indicates that at least one ticket is `held`, `failed`, `needs-human`, or `needs-clarification`. Tickets in `rejected`, `pr-ready`, or `pr-open` alone do not cause a nonzero exit.
- **Continuous intake.** `factory run --watch` keeps polling. Press Ctrl+C to stop. Exit codes for `SIGINT` and `SIGTERM` are 130 and 143 respectively.
- **Monitor progress.** Run `factory web` from any directory and open the printed local address. The default view includes [all projects registered under one storage root](storage.en.md#board). For a single project and its configuration, run `factory web --current` at the project root. The default port is 4317. Use `--port 0` for automatic selection. The server listens on `127.0.0.1` only, with the board at `/` and read-only JSON at `/api/board`. Titles are visible. Bodies and raw logs are hidden.

#### Background board and LAN access

This section applies to **macOS user sessions**. the `web` operation of `factory service` manages the current project's read-only board as a user-level background service. It uses only the current user's `gui/<uid>` domain, requests no administrator rights, and identifies services by the real project root: different path spellings and links into one project map to the same service label.

- **Registration.** `factory service install web` only records configuration and runs preflight; it does not start the service. The output lists the registration label, port, and log path. Without an explicit port the fixed port is 4317. `factory service port` with `--port` changes the port for the next start without touching a running instance.
- **Starting.** `factory service start web` starts the board in the background on the fixed port and registers a logon item, so it recovers after closing the terminal, logging in again, or rebooting, and the system restarts it after an abnormal exit. It probes the port first: if another process holds it, the command exits nonzero with recovery guidance and never terminates the occupant, switches ports, or modifies an existing service. A first standalone start may complete registration on its own. Repeating the start while the same configuration is already running reports success without creating a second instance.
- **Status and logs.** `factory service status web` distinguishes not installed, stopped, running, and unavailable, and prints the project, listening scope (local or LAN), port, logon recovery, and log location. Unavailable reasons include an expired certificate, a missing network address, or a damaged registration, together with recovery guidance. `factory service logs web` shows the local log path and recent lines; logs are never exposed over the network.
- **Stop and uninstall.** `factory service stop web` stops the service, removes the managed logon item, waits for the process to exit and the port to be released, and releases the LAN occupancy record. Repeating the stop succeeds and reports that it was already stopped. A stop keeps user logs, registration, certificates, private keys, and password files. `factory service restart web` restarts safely. `factory service uninstall web` stops first and then removes the managed registration, without deleting tickets, run evidence, user configuration, logs, or certificates.
- **Ownership and recovery.** When the registration is damaged or missing, stop still confirms ownership from the service label, process, and logon item before stopping and reports the configuration problem. Unrelated processes or another project's service on the port are never terminated. A manually started board on the same port or a hand-written LaunchAgent conflicts with a managed start: stop or uninstall the old instance first instead of silently taking it over.
- **Foreground compatibility.** Without the new options, `factory web` still listens on loopback only, needs no authentication, accepts an explicit port or `--port 0` for a temporary port, and releases the port on Ctrl+C. The foreground board uses a temporary port; the background board uses the fixed port from its registration.

**LAN access adds the following restrictions when explicitly enabled.** Foreground and background share the options `--lan`, `--lan-address`, `--lan-cert`, `--lan-key`, `--lan-password`. The service process reads the password file itself; the password content is never stored in service configuration, logon items, command arguments, logs, or command output.

- **Enabling conditions.** The selected address must be an RFC 1918 private IPv4 address currently present on a local network interface. The certificate must be valid PEM within its validity period and its SAN must include the selected address. The private key must match the certificate. The private key and password files must be regular files owned by the current user and unreadable by group and other users. After trimming one trailing newline, the password file must contain 32 to 256 non-whitespace ASCII characters. Any violation exits nonzero with the reason and never downgrades to plaintext or all-address listening.
- **Access control.** The board listens only on the selected private IPv4 interface's HTTPS port, not loopback or all addresses. Sources are judged by the actual socket peer: only RFC 1918 private sources are accepted, spoofed proxy headers are ignored, and anything else receives 403. Host must equal the selected address plus port, and Origin must be empty or the same HTTPS origin, otherwise 403. Access uses browser Basic authentication with the fixed user name `factory` and the password from the password file; missing or wrong credentials receive 401 with an authentication challenge. Only GET is accepted and write methods receive 405. Only one project may enable LAN access at a time, shared by foreground and background; the occupying project's address is shown in the error, and you stop it before enabling another.
- **Certificate rotation and expiry.** The certificate is read once at startup. Replacing the file while running has no effect until `factory service stop web` and `factory service start web`. When it expires while running, clients fail the TLS handshake and the status command reports unavailable with an expired-certificate reason. If the selected network address changes or disappears, the board never switches to another interface or plaintext; status reports unavailable with the missing-address reason and asks for a manual restart.
- **Common failures and recovery.** On a busy port, choose a free port and start again. For an expired certificate or SAN mismatch, renew the certificate with the selected address in its SAN, then stop and start. If the password is too short, contains whitespace, or is non-ASCII, regenerate the password file and keep it readable only by its owner. Tighten overly open permissions to owner-only. For missing or malformed files, check the paths and PEM contents. If another project already enabled LAN access, stop it first. If the selected address is no longer on an interface, check the current network address.
- **Cleanup after stop.** A normal stop removes the managed logon item, ends the process, and releases the port and LAN occupancy record, so the board does not start after logging in again. A repeated stop succeeds and reports already stopped. User logs, registration, certificates, private keys, and password files remain intact. `factory service status web` then reports stopped or not installed.

### Restart or retry

Confirm the old process has exited before restarting. A restart recovers the queue. For tickets left `running` after interruption, the coordinator verifies the recorded local integration commit. Confirmed merges become `merged`. Otherwise the ticket becomes `failed` without automatic replay.

`NO_CHANGES` puts a ticket into `held`. If the implementation is empty, check the assigned directory, target files, and ignore rules. If a repair is empty or reverts all delivery, check the previous candidate and check feedback. The engine retains the worktree and existing candidates and does not create an empty commit.

Resolve the underlying problem first. Use `factory retry APP-128` only on a regular ticket in `held` or `failed`. It retains the specification and answers. The next run uses a new attempt and worktree and does not reuse prior approval. For externally assigned jobs, follow [scheduler recovery](pipelines.en.md#recovery).

SQLite stores the queue. Legacy projects use `.factory/state/queue/` until migration. Confirm the old process has exited before starting another. Do not manually delete locks or rewrite state. When `--watch` exits, development worktrees awaiting review or already queued may remain. A restart recovers the queue but does not automatically take over or clean up old worktrees. Compare the attempt's `workspaces.jsonl` with `git worktree list` or the Orca worktree list. After confirming candidates are handled, no process uses the worktree, and you no longer need the original worktree, have the original provider clean it up.

## Merge gate and human approval

This section covers **single-queue projects**. A ticket in `needs-human` has released its development slot. Only an authorized operator can confirm a candidate in a local terminal. Bots cannot sign, access approval credentials, or edit ticket state.

### Identify the commit

1. Run `factory status` and find the ticket in the JSON whose `id` matches and whose `state` is `needs-human`. Record `attempt`, `base`, the full `head`, and `merge.reasons`. Use the ticket's candidate `head`, not the HEAD of the currently checked-out branch.
2. Substitute the actual commits into `git diff <base> <head>` and personally verify scope and risk. Open `<state>/runs/<id>/<attempt>/policy.json`, read `<round>-check.json` and `<round>-review.json` in the same directory according to its `round`, and verify acceptance criteria, check results, and review concerns item by item. The CLI does not judge content correctness for you.
3. Choose one action below in a local interactive terminal. Replace `HEAD_SHA` with the full 40- or 64-character lowercase commit ID and `REASON` with a nonempty single line of at most 2,000 characters. Reasons are recorded. Omit secrets.

| Decision | Command | After verification |
|---|---|---|
| Approve | `factory approve APP-128 --head HEAD_SHA --reason "REASON"` | Enters `merge-queued` for integration checks on the latest base |
| Reject | `factory reject APP-128 --head HEAD_SHA --reason "REASON"` | Ends in `rejected` |

Both stdin and stderr must be connected to a terminal. Retype the action, ID, and first 12 commit characters exactly as prompted, for example `approve APP-128 0123456789ab`. Other input cancels. Before approval the engine verifies the attempt, candidate branch, check and review digests, and configuration. The file `human.json` records the local username, action, commit, reason, and time.

### Which changes pause

Reviewers record evidence. The project’s `merge` policy and the actual diff determine whether a human must decide. These are the defaults.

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

- `risk-based` (the default) escalates to a human when a file matches `humanPaths` or the sum of added and deleted lines is strictly greater than `maxDiffLines`. `manual` escalates everything. The `auto` mode skips the path and line thresholds above.
- Differences whose line count cannot be computed, such as binary content, and tickets created with `factory add ... --require-human` always go to a human, in every mode. Title and body do not change the policy.
- `humanPaths` matches files by exact repository-relative path, and directories ending in `/` match by prefix. Wildcards are not supported. Both `humanPaths` and `protectedPaths` are normalized to Unicode NFC and compared case-insensitively.
- Protection rules take precedence. For example, the default `.github/` appears in both lists, so changes go directly to `held`. Deletion, file type changes, or changes to protected paths cannot be released by human approval.

For example, adding 250 lines and deleting 150 in ordinary files totals exactly 400. That meets the default limit. One more line triggers human review. A single line in a protected file blocks the change.

## Delivery methods

The default single queue uses `local` for `delivery.mode`. After integration passes with a stable base, the engine fast-forwards the local branch without pushing. [Specification settings](specification.en.md) control Issue publication separately. For GitHub PR delivery, add these fields to the shared configuration.

```json
{"delivery":{"mode":"pull-request","autoMerge":false}}
```

Under `pull-request`, direct fast-forward is forbidden even when `merge.mode` is `auto` or the candidate has been approved by a human. After the integration check passes, the ticket enters `pr-ready`. The original candidate commit remains unchanged and the local base does not move.

Single-queue PRs support GitHub only. Local overrides cannot remove the PR requirement or change its base. Verify what will be published, Git authorship, and `origin`. Fetch and push must target a single GitHub repository over HTTPS or SSH. Sign in to `gh` first. The factory cannot identify private content for you.

| Situation | Operator action |
|---|---|
| `pr-ready` | `factory pr open APP-128` pushes the branch and opens or reuses an exact match. It sends the original candidate and its history, leaving the temporary integration commit local |
| Base advanced before opening | Run `git pull --ff-only` and retry `factory pr open APP-128`. Once in `merge-queued`, rerun `factory run` before opening the PR |
| `pr-open` | Wait for GitHub review and merge. The candidate SHA is fixed. Avoid new commits, rebases, and Update branch |
| Merged on GitHub | Run `git pull --ff-only` on the base, then `factory pr sync APP-128`. Only after verifying the target branch, PR head, merge status, and local inclusion of the merge result does the ticket become `merged` |

The PR head and merge result may have different SHAs. If integration must be repeated and the candidate still matches, close the old PR, run `factory pr sync APP-128` to mark it `rejected`, then create a ticket on the new base. A changed candidate stops verification and requires a maintainer to inspect history.

### Automatic merging for low-risk PRs

In a single queue, `"autoMerge": true` applies only to `pull-request` and defaults to off. Enable it in shared configuration only. Local settings cannot then override checks, protected paths, languages, or merge policy.

After an operator runs `factory pr open <ID>`, the engine tries to merge tickets that did not require human approval. The next idle `factory run` checks again. When idle, `factory run --watch` checks each ticket at most once a minute. Candidates that required a human decision still need a manual merge on GitHub after local approval. The scheduler does not manage PRs created outside the ticket workflow.

The PR must be mergeable, in the same repository, at the same candidate commit and unchanged base, and out of draft. Effective GitHub rulesets must require PRs and checks against the latest base, with no bypass actors or additional approval requirements. Each required check must succeed under its specified app. Pending checks, missing evidence or uncertainty leave the ticket in `pr-open`. After a remote merge, update the local base and run `factory pr sync <ID>`.

## Approval advice

Advice estimates the probability (0 to 1) that a change needs expert review. It cannot approve or reject a ticket, change queue order, trigger a merge, or replace human confirmation.

Single-queue projects may set `approval` in shared or local configuration. Omit it to skip advice requests. Pipelines require shared configuration. See [delivery risk review](pipelines.en.md#deliver).

```json
{
  "approval": { "provider": "decisionsApi", "model": "typesafe/jev-1.13", "auto": false }
}
```

Run `factory advise APP-128` only for tickets in `needs-human`. With `"auto": true`, the engine also requests advice once before the candidate enters `needs-human`. **Requests may incur charges.**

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

## Build and install

Use `factory install` to set up a project. Use `factory build` to distribute plugins separately. Installation builds in a temporary directory and leaves the existing `dist/` untouched. Plugins require `factory` on PATH.

Add `--dry-run` to preview writes. Platforms can coexist. The installer preserves unmanaged `AGENTS.md`, `orca.yaml`, and `.agents/plugins/marketplace.json`. If managed files have local edits, back up and compare the changes before resolving the conflict.

| Platform | Installed project content |
| --- | --- |
| `orca` | Project-level `orca.yaml`, seven role definitions (`.factory/tools/orca/bots/<role>/SOUL.md` and `SKILL.md`), and the native sidebar `orca-plugin.json` and `panel/index.html` |
| `codex` | Seven role TOMLs under `.codex/agents/`, project `.agents/plugins/marketplace.json` (kept if it already exists), and `plugin.json`, `.codex-plugin/plugin.json`, and `skills/` under `.factory/tools/codex/` |
| `dsh` | `package.json`, `cordis.patch.yml`, and `skills/<team>-dsh-<role>/` under `.factory/tools/dsh/`. Nothing is written to the seven role skills under `.agents/skills/` |

The project skill lives at `.agents/skills/<team>-factory-<platform>/SKILL.md` and the install record at `.factory/installs/<platform>.json`. Running `factory init` adds missing ignore rules and preserves existing configuration. To switch runners, check the [effective settings](#runner-selection).

### Updating the project

After upgrading the CLI, run `factory update agents --dry-run` in your project. Review the plan before running `factory update agents` for all installed platforms. The older form `factory update [target]` still works.

When you omit the target, all installed platforms are checked first, and files are written in sequence only once every check passes. If a write fails midway, platforms already updated are not rolled back. The current CLI is used by default. `--latest` temporarily fetches a newer CLI from npmjs without replacing the global installation. `--latest --dry-run` only prints the plan and makes no network requests.

| Update one platform | Effect and recovery |
|---|---|
| `factory update agents codex` | Refresh project agents and plugin sources. Add `--activate` to register the local marketplace and refresh the cache. If activation fails, project files are already updated. Verify the source and retry |
| `factory update agents dsh` | Check linked profiles first and preserve registrations and links. Older skills-only installations also gain an Agent Preset. Restart DSH and start a new session |
| `factory update agents orca --team-name MyName` | Check the current binding and update project files, bound skills, and managed `SOUL.md`. Keep `bot.json`, IDs, sessions, and groups. Project-only installs update the project alone |

Specify `orca` to use `--team-name` or `--bot-prefix`, separately or together. These verify the current binding. They cannot rename or switch teams. Missing bindings, repeated options, or name mismatches stop the update before downloads and writes. For older teams, see [team instances](#project-team-instances).

### Enabling natively on the platform

Codex and Orca write project files by default. To also call the local plugin manager, use `factory install codex --activate` or `factory install orca --activate`. Codex registers the project as a local marketplace and installs the plugin. If Orca requires approval, verify the source, permissions, and content, then run `factory install orca --activate --approve <fingerprint>` with the fingerprint it provides. The old fingerprint becomes invalid when plugin content changes.

The `.factory/tools/codex` directory generated by `factory install codex` is a native Codex plugin directory. Users enable it from the Codex native plugin marketplace.

`factory install orca` generates the native sidebar `orca-plugin.json` and `panel/index.html`. After installation, run `orca plugin install ./.factory/tools/orca` in the project and approve the fingerprint to enable the static roles and workflow sidebar. The sidebar only shows role and workflow references. Use `factory web` for the live board.

#### DSH presets and skills

Run `factory install dsh` at the project root. The default command registers a local plugin in the DSH `web` profile only. Keep `.factory/tools/dsh` in place for both the presets and the skills. Restart DSH Web and open a new session. Built-in presets and the default model stay unchanged. Factory skills mount only inside factory presets.

Start a new DSH Web session and select the **Software Factory · standard** Agent Preset (default team, ID `software-factory.standard`). For example, ask the coordinator to delegate product and technical planning separately and summarize the differences. It delegates to `spec`, `tech`, `build`, `review` and `repair` through the native `subagent` tool’s `agent_preset` field. You can also select each role manually. Only a human can select `approve` on demand to assemble evidence. It has no approval authority. Turn on Team in the session for the DSH shared task board. The plugin registers role skills and presets together and preserves your default preset, model and permission settings.

Children share the current workspace. Authorize implementation or repair only in an assigned isolated worktree. Other role presets add no file-writing or shell tools. Manually selecting a preset does not enforce read-only access. Host plugins may provide additional tools, so check the effective DSH session permissions. With pipelines enabled, `factory start` schedules `dsh headless` and enforce machine gates. The Team board does not trigger commits or merges.

#### Headless, updates and removal

Run `factory install dsh --profile headless` separately to register the plugin only in `headless`. This entry point keeps per-role scheduling and the default model. It has no preset selection flag. With a model configured, try a read-only role from the project root.

```sh
dsh headless --json --permission-mode read-only --approval-policy never 'Load standard-dsh-spec and list questions to clarify before exporting a report'
```

- Preview project changes with `factory install dsh --dry-run`. The preview does not call DSH. Use `--project-only` to deploy project files without creating new links. Existing links remain protected.
- Use `factory update agents dsh` to upgrade the linked plugin in place and preserve registration. If several profiles share this directory, update them together before installing another profile. Open new sessions after the update.
- Factory checks managed files and the effective DSH configuration before writing. Back up edits, then inspect `dsh --profile web --dump-config` locally for duplicate preset names, duplicate IDs or disabled entries. Restore the managed files and links or choose a separate profile. Keep the full configuration out of public issues.
- To remove a registration, run `dsh plugin --profile web remove software-factory-standard-dsh` or `dsh plugin --profile headless remove software-factory-standard-dsh`. Keep the directory while any other profile uses it. Replace `standard` with the team ID for a custom team.

<a id="orca-run"></a>

## Running tickets with Orca

**Rule out duplicate dispatch before retrying a failure, timeout, or missing receipt.** Compare `<state>/runs/<id>/<attempt>/room.jsonl` with native Orca automations and group messages. Confirm that the previous schedule cannot run again, the bot has stopped, and the worktree has been inspected.

| What to verify | How to check |
|---|---|
| Availability of all seven roles | `factory bots --native` checks IDs and pause status. `factory bots` checks managed skills and identity files |
| Group and default respondent | `factory group --dry-run` checks members and the default respondent. For missing members, [verify bindings](#binding-group-sync-and-upgrades) |
| Group intake | Verify the entry point with `factory intake --check`, then see [example messages](#submitting-and-tracking-requirements-in-a-group) |

Use `factory install orca --project-only` for project files alone. Running any role through `orca` requires a named active instance, seven distinct bot IDs, and a matching local group. A failed check prevents claims and never redirects work to private chat.

### Project team instances

For an existing six-bot Orca installation, keep its original identities and create a separate seven-bot team with `factory install orca --setup --team-name Next --bot-prefix Next`. Use an unused name and prefix. An in-place refresh cannot establish the identity of the additional Tech Planner. Always verify with `factory bots --native` and `factory group --dry-run`.

Use `--team` for the template, `--team-name` for the group name prefix, and `--bot-prefix` for the bot name prefix. The command below uses `standard`, plans a group called **Payments Team**, and names its coordinator **Orders Coordinator**.

```sh
factory install orca --team standard --team-name Payments --bot-prefix Orders --dry-run
```

A normal install sends no creation cards. Unregistered bots appear as `pending`. The active instance in `.factory/installs/orca.json` supersedes the legacy `orcaBots` mapping. Only one instance is active per project. For seven existing roles without fixed IDs, verify the roster before binding.

### Preparing native bots

Run `factory install orca --team-name MyName --setup` in a regular terminal to start. No existing bots or chat sessions are required. Add `--dry-run` to only preview the seven role names, purposes, and group name without accessing Orca. `--setup` cannot be combined with `--takeover`, `--wait`, `--bots`, or `--project-only`.

- **New team** The factory first inspects the local roster. On macOS, if Orca accessibility can identify the blank form, the factory pre-fills names and purposes. The owner selects Agent and clicks **Create bot**. When the screen is locked or controls cannot be identified, follow the terminal prompt to create them via **Bots → + → New bot → Start from scratch**. The terminal waits for the new IDs. Press Ctrl+C to exit.
- **Bots with the same name or early exit** Unbound bots with the same name stop the guide. To keep them for another team, use a new prefix. To use these bots, verify the seven names, add any missing roles, then run `factory install orca --team-name MyName --bots --wait` with the same team name and prefix. `--bots --wait` only waits for the seven native bots to be ready. If the group chat is not yet synced, the command exits with code 1 and `group.status` in the output is `pending`. Follow `group.next` and retry.
- **Optional creation cards** If bots already exist, install the project files first, then run `factory bots --offer --agent dsh` from that bot's chat. This command sends seven creation cards to the owner. Add `--dry-run` for a pre-check only. If cards were already sent, handle them first to avoid duplicate creation.

### Binding, group sync, and upgrades

Both `--setup` and `--bots --wait` verify seven unique IDs, install skills, then try to sync the native group. Both keep the existing `SOUL.md`. A normal `factory install orca` can upgrade a bound instance and sync the group. `--project-only` skips native sync.

- **Inspect first.** `factory group --dry-run` uses sqlite3 to read the group name and seven IDs. If the default name is absent, a unique local group with exactly the same members can be reused. The result includes `expectedName`. Conflicting names or multiple matches stop synchronization.
- **Create a missing group.** Select all seven members in Bots → + → New group or run `factory group`. Automatic creation targets macOS Orca 1.4.321 with the screen unlocked, accessibility enabled, and the Bots sidebar visible.
- **Wait while locked.** `factory group --wait` probes read-only, checks again when unlocked, and attempts creation at most once. Ctrl+C cancels the wait. Check the group before retrying a failed attempt.

The Project association in Orca settings and the project installation record are independent: they are stored separately, and changing either association does not automatically change the other record.

Use `--takeover` only when you explicitly intend to replace bot identities. It backs up the original `SOUL.md` to `.<team>-factory-SOUL.<sha256>.bak` in the same directory and keeps IDs, group chats, models, and `bot.json`. At startup, if a bot with the same name has changed ID, `factory bots --native` shows `id-mismatch` and the runner stops before claiming tickets.

Multiple teams can coexist, but each project enables one instance at a time. Stop the watcher, switch back to a registered team with `--team-name` and `--bots --wait`, then restart.

### Submitting and tracking requirements in a group

A new room defaults to its own Coordinator. Send plain text in the main group conversation without a mention. If an older group routes to Approver, explicitly mention the team's Coordinator. Mention other roles for advice. Look for a ticket ID and state from the factory. A suggestion alone does not queue a ticket.

| Owner action | Example message | Expected result |
|---|---|---|
| Submit | `提交需求：factory CLI需要支持查看版本` | One `ORCA-…` ID, type, entry and queue state. For an ambiguous request, use the code from the summary in the very next message, e.g. `确认提交 ABCD1234`, within 24 hours. |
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

### Native group dispatch

Before starting, verify `factory bots --native` and `factory group --dry-run` at the project root. Confirm that each bot has an owner Home, a fixed group member session, and the required local automation permissions. The engine only auto-dispatches `spec`, `tech`, `build`, `repair`, and `review`.

Use `factory workflow` for roles and names from the [workflow contract](../src/contract.mjs). Each dispatch follows this sequence.

1. The factory only asks the owner Home of the corresponding bot to schedule a one-shot automation for its own group seat (`--runs-in chat:<memberSessionId> --once`). Home does not execute tickets. During Home and automation, changing SOUL, configuration, or memory yourself, and delegation, are forbidden.
2. A native group message activates the role with a pointer to a local temporary assignment file. Parallel tickets may share the same role session, so verify ticket, round, role, permission, and assigned worktree each time. If the file is missing, stop and report. Execute only in that worktree. Actual permissions are enforced by Orca, and this is only for trusted projects.
3. Roles reply directly in the group with their final answer, without @-mentioning other members and without copying knowledge base text, temporary assignments, or sensitive material. The `review` reply is only evidence and does not decide flow. The factory reads the receipt of this group message.

## Configuration and permissions

Shared configuration lives in `.factory/config.json`. Local paths and model choices can go in the ignored `.factory/local.json`. Local configuration overrides shared configuration by top-level key. When overriding `knowledge`, provide the full array. Restart the long-running process after changing configuration.

Local settings cannot enable or override `pipelines`. With pipelines enabled, `issues`, `approval`, `merge`, `delivery`, `protectedPaths`, `check`, `checkEnv`, `checkTimeoutMs`, and `baseBranch` must come from shared configuration.

**The trust boundary is the local OS account and execution environment.** Even with full human approval enabled, `check` may run scripts and code from the candidate worktree before approval. A worktree only isolates Git files. Terminal confirmation and worker process markers cannot defend against malicious processes under the same account. Run only in trusted projects and isolate sensitive credentials. Use `protectedPaths` to protect key tests, scripts, and configuration, or have a trusted external program perform independent checks.

| Field | Initial value | Purpose |
| --- | --- | --- |
| `team` / `baseBranch` | `standard` / branch at initialization | Select the team and local integration branch |
| `runner` / `runners` | `codex` / unset | Default runner and per-role runner overrides |
| `workspaceProvider` | unset | Worktree provider, either `orca` or `git` |
| `concurrency` / `maxRepairs` | 2 / 1 | Parallel ticket count 1–64. Repair budget per ticket attempt 0–50 |
| `pollMs` | 1000 | Polling interval while resident, in milliseconds |
| `check` | `["npm","test"]` | Command and argument array, launched directly. Run once each after candidate and integration static checks pass |
| `checkEnv` | `[]` | Extra environment variable names allowed for check processes |
| `checkTimeoutMs` / `agentTimeoutMs` | 300000 / 1800000 ms | Limits for one check run and one role execution, respectively |
| `protectedPaths` | `[".github/",".env*"]` | Project-added protected paths. The engine always protects `.factory/` and `.gitmodules`, and blocks deletion and type changes |
| `issues.provider` | `gh` | [Publication after specification checks](specification.en.md) |
| `maxSpecRepairs` | 2 | Specification repair rounds per attempt, from 0 to 8 |
| `docs` | `{"languages":["en"],"primary":"en"}` | [Documentation language](#documentation-language) and translation pairing |
| `merge` | `risk-based` | Merge gate. See [Merge gate and human approval](#merge-gate-and-human-approval) |
| `delivery` | `{"mode":"local"}` | Delivery method after integration. See [Delivery methods](#delivery-methods) |

Check processes inherit only the existing `PATH`, `HOME`, `TMPDIR`, `TMP`, `TEMP`, `LANG`, `LC_ALL`, `LC_CTYPE`, `SystemRoot`, `USERPROFILE`, and `PATHEXT`. When tests depend on Java, add `"checkEnv": ["JAVA_HOME"]`. The allowlist only constrains check commands. Role processes still inherit the launch environment.

### Runner selection

`runner` sets the default, which can be `codex`, `dsh`, `orca`, or `command`. `runners` overrides it per role. Here the specification and repair roles use DSH, and the others use Codex.

```json
{
  "runner": "codex",
  "runners": { "spec": "dsh", "repair": "dsh" },
  "dshPatches": { "spec": "spec.patch.yaml", "repair": "repair.patch.yaml" }
}
```

The `dsh` runner uses the user's local DSH default model. Distributions no longer bundle model patches. `dshPatches` is an optional per-role patch path resolved relative to the project root. When unset, the user's default model is used. `workspaceProvider` accepts `orca` or `git`. By default, a `runner` set to `orca` uses `orca worktree`, and other headless runners use `git worktree`.

Specification phases are read-only, including `spec-fix`. The runner reads `FACTORY_SPEC_PHASE` and `TYPE` on the first line and returns JSON as prompted. During implementation, only `build` and `repair` can write to the workspace.

For a custom program use `"runner":"command"` and `"command":["my-agent","--stdio"]`. Read prompts from stdin and write the final result to stdout. The program must distinguish roles by `FACTORY_ROLE` and enforce `FACTORY_PERMISSION` itself.

## Product and architecture knowledge base example

The `factory context` command reads local material and prints sources and gaps without invoking a model. A single queue searches for relevant Markdown under each root. Pipelines load entry indexes only. Use `factory knowledge read 1 index.md` to read a specific file from the first source on demand.

This example uses the [product example](product/index.en.md) and [architecture guide](architecture.en.md) in this repository. Register only authorized directories. In particular, the second source covers the entire documentation directory.

```json
{
  "knowledge": [
    {"kind":"product","root":"docs/product","entry":"index.md","required":true},
    {"kind":"architecture","root":"docs","entry":"architecture.md","required":false}
  ]
}
```

Set `root` to an absolute or project-relative path. Use a library-relative path for `entry`, avoiding symlinks and `..`. A missing, unreadable, or empty entry marked `required: true` prevents startup. The engine checks again before role execution. Inspect the actual references to verify coverage.

## Documentation language

`factory init` sets new projects to English only. Older projects that omit `docs` also use English only. This repository uses Chinese as its primary language and English for translations. Conversation language, runner, and list order do not determine the primary language.

Set the top-level `docs` object in `.factory/config.json`. The table below shows the complete form of the object. When overriding in `.factory/local.json`, the whole object must also be provided.

| Goal | `docs` value | Primary and translations |
|---|---|---|
| Chinese only | `{"languages":["zh"],"primary":"zh"}` | Chinese `guide.md` |
| English primary | `{"languages":["en","zh"],"primary":"en"}` | English `guide.md`, Chinese `guide.zh.md` |
| Chinese primary | `{"languages":["en","zh"],"primary":"zh"}` | Chinese `guide.md`, English `guide.en.md` |
| Add French | `{"languages":["en","zh","fr"],"primary":"zh"}` | Chinese `guide.md`, English `guide.en.md`, French `guide.fr.md` |

`languages` must be a non-empty list. Tags must not repeat after lowercasing, and `primary` must be in the list. The primary document has no language suffix. Each translation is translated from the primary document and uses `X.<language>.md` in the same directory. Before switching the primary language, arrange migration of the primary document and translations and fix inbound links. Changing the configuration does not translate, rename, or delete existing files.

### Check pairing

Run `factory docs check` from the project root. The command is read-only and needs no `--dry-run`. In the output JSON, `policy` is the effective configuration, `files` is the number of checked files, and `ok` is the check result. On pairing failure the exit code is 1. Fix according to the paths and messages in `issues` and retry. Fix invalid configuration first.

- **Full check** covers the root `README.md`, Markdown under `docs/`, and under `proposed/`, `implemented/`, `rejected/` in `.agents/notes/`. It skips `AGENTS.md`, archives, and temporary evidence. Enabling a new language shows the missing translations for existing primary documents.
- **File names** use uppercase `README`, lowercase `.md`, and lowercase language suffixes. The checker recognizes configured languages plus `en` and `zh`. The full check ignores existing files with a primary-language suffix or with unenabled English/Chinese translations. Tickets that add or modify such files report an error.
- **Ticket check** runs in the candidate and integration stages, reading the Git versions and paired files touched by this change. `--kind readme` also checks subdirectory READMEs touched by this change. When the primary document has substantive changes, all enabled translations must be synced in the same ticket. Change comparison ignores blank lines and trailing whitespace, so adding trailing spaces to a translation cannot pass the check. Fixing a translation alone is allowed. If the check fails, first handle `docs.issues` in the stage record. The project check for this round does not run.
- **Verification boundary** covers whether primary documents and translations both exist, are non-empty, and have matching Markdown heading levels, list types and counts, table shapes, code, and links. The checker does not judge the actual writing language. Independent reviewers verify facts, terminology, translation meaning, link reachability, and anchors, but only provide evidence and suggestions and do not decide flow.

### Note lifecycle and references

`factory docs init --dry-run` previews missing paths. Omit the flag to create four state directories with six categories each. Existing files are preserved. Templates are available in English and Chinese. Check `unsupported` for languages that require manual authoring. Migrate existing documents before changing the primary language.

`factory docs check` also reports `notes`, `archives` and `references`. Counts can overlap. It checks the note layout and status, frozen contents and [local references](documentation.en.md). Run `factory docs check --base <sha>` with the full base commit to catch stale translations and changes to historical records. CI uses the PR base or the previous main commit. An independent reviewer still checks meaning and ownership.

Move a proposal and all translations together on a maintenance branch. Update sections and incoming links. For a retired, committed decision, preview `factory docs archive <path> --dry-run` with the primary path relative to the repository root, then omit the flag. This writes an archive date, moves the group and records digests in `.agents/notes/archive-lock.json`. Submit the entire change in one PR. Workers cannot use the archive command. The normal ticket gate still blocks file deletions.

## Build plugins and extend teams

The core `factory` CLI exists only in the factory source and in the distribution archives produced by `npm pack`. `factory build` renders native plugin packages from `teams/<team>.json`, defaulting to all platforms (`orca`, `codex`, `dsh`) into `dist/` under the current directory. You can build a single platform and use `--out` to choose the output directory. Each `dist/<platform>` is only a native plugin package, with no `src/` or `bin/`, and cannot bootstrap itself. Every platform plugin reuses the `factory` CLI available from PATH.

To add a team, write a team definition modeled on `teams/standard.json`, keeping the coordinator and six model roles. In the factory repository, run `factory build --team billing` to build the example team billing, then in the target repository run `factory install codex --team billing` and `factory init --team billing --runner codex`. Existing projects must explicitly change `team` in configuration.
