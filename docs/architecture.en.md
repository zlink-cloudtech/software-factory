# Software Factory architecture

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[Overview](#overview) · [System architecture](#system-architecture) · [Key workflows](#key-workflows) · [Data model](#data-model) · [Extensions and platform adapters](#extensions-and-platform-adapters)

## Overview

Software Factory uses the shared `factory` CLI to coordinate specification, development, independent checks, and delivery. A project can run a single queue or use Issues to separate planning, development, and delivery into three pipelines. Both modes share specification checks and development logic, with distinct handoffs and completion evidence.

This guide is for maintainers and integrators. It covers component responsibilities, ticket workflows, persistence boundaries, and platform adapters. For day-to-day tasks, see the [runbook](operations.en.md). For pipeline setup and recovery, see the [pipeline guide](pipelines.en.md).

Archiving tickets in terminal states is a target design. Its goal is to make ticket history, ticket status, and delivery outcomes consistent. Sections marked “target design” describe intended behavior. Consult the linked source and runbook for current behavior.

## System architecture

The CLI loads project configuration and starts the corresponding control flow. The engine owns tickets and the merge queue in single-queue mode. In Issue pipelines, planning registers the Issue, the scheduler leases work to local or remote workers, and the scheduler verifies candidates and delivery results. Git and the Issue platform provide baseline, authorization, and delivery evidence. The factory keeps the corresponding checks and evidence locally.

| Behavior to trace | Starting module |
|---|---|
| Ticket intake | The [CLI](../bin/factory.mjs) loads settings. The [engine](../src/engine.mjs) manages dependencies, attempts, and state |
| From request to Issue | [Planning](../src/planning.mjs) retains drafts, [clarification](../src/clarification.mjs) records answers, [validation](../src/spec-schema.mjs) checks structure and evidence, and [publication](../src/issues.mjs) verifies receipts |
| Single-queue merge | [Policy](../src/merge-policy.mjs) assesses risk. The engine serializes integration. [PR handling](../src/pull-request.mjs) and [automatic merging](../src/auto-merge.mjs) verify the remote |
| Assignment of authorized Issues | [Pipelines](../src/pipelines.mjs) connect [Issue checks](../src/backlog.mjs), the [scheduler](../src/scheduler.mjs), and [workers](../src/worker.mjs). A stale assignment cannot submit results for the current one |
| Remote delivery | [Candidate verification](../src/candidate.mjs), [delivery](../src/delivery.mjs), and [repair](../src/repair.mjs) check candidate integrity, merge conditions, and repair authorization respectively |
| Ticket and scheduler storage | The file backend of [ticket storage](../src/storage.mjs) saves ticket JSON. The SQLite backend also writes events alongside ticket records. The [scheduler](../src/scheduler.mjs) separately records authorizations, leases, and candidate receipts for Issue pipelines |
| Factory operations | The [factory query service](../src/factory-service.mjs) selects projects, reads tickets, and aggregates stage and dispatch metrics. The [Web server](../src/web.mjs) exposes read-only queries to the console and monitoring dashboard |

### Factory query service

`factory status` and `factory metrics` call the service in process and work without a Web server. The engine and query service use the same [ticket reader](../src/ticket-records.mjs) for default types and planning entries on older tickets. Local execution details in CLI status stay on the command line. The [Web ticket view](../src/ticket-view.mjs) selects fields for display and joins scheduler progress and history annotations within each project. Registry identifiers distinguish tickets with the same ID in different projects.

The console refreshes summaries and requests details when an operator opens a ticket. The separate monitoring dashboard requests aggregates for a time window and loads dispatch records by page. Both use local read-only endpoints. Older clients can still read the full snapshot at `/api/board`. The monitoring link can point to an external dashboard. See the [runbook](operations.en.md#web) for endpoints and configuration.

### Local process locks

The single queue, pipeline scheduler, and storage maintenance share the [process lock implementation](../src/process-lock.mjs). Acquisition publishes the PID and a random identifier in one symlink operation. Recovery checks that both the owner and any process already recovering the same lock have exited. Live processes and processes whose exit cannot be confirmed remain protected. A short SQLite write transaction serializes recovery and releases when the process exits. An atomic rename replaces the owner and consumes the recovery marker, so the next call can retry an interrupted recovery. Linked Git worktrees share the recovery mutex file in the common Git directory.

### Stages and permissions

The [team template](../teams/standard.json) defines responsibilities. In the [workflow contract](../src/contract.mjs), `WORKFLOW` describes stage order, `permissionFor` sets role permissions, and `botMap` supplies default names. Inspect the current mapping with `factory workflow`.

- **Planning is read-only.** Even when the fixer handles `spec-fix`, it can only return a revised specification. Progress depends on [specification checks](specification.en.md) and project workflow.
- **The engine owns commits.** Only implementation roles `build` and `repair` can write the assigned worktree. Roles cannot commit or change branches. The engine verifies the branch, HEAD, and cleanliness of read-only worktrees.
- **Review and approval are separate.** The `review` role records concerns. The `approve` role can organize evidence on request and has no approval authority. Pipeline advice can only [escalate review requirements](pipelines.en.md#deliver).

### Component responsibilities for terminal-state archiving (target design)

The engine and pipeline scheduler verify their respective transitions and commit state and events through ticket storage. The ticket record is the authoritative source for the lifecycle shown on the board. Scheduler jobs, Git, and the Issue platform supply evidence for transitions. The board determines archive eligibility from the persisted ticket state. Workers and reviewers submit execution results or evidence. When a human decision is required, an authorized operator makes the decision. The engine or pipeline scheduler then verifies and persists the corresponding transition.

## Key workflows

### Workflow core

![Single queue tickets finish at merged. Pipelines wait for Issue authorization and finish at done after delivery.](images/workflow.en.png)

<details>
<summary>View the diagram in Chinese</summary>

![单队列与三条生产线的中文流程图](images/workflow.png)

</details>

The diagram shows successful paths. For the date filter, the product planner confirms that the end date counts. The technical planner links that condition to implementation and test tasks. An independent reviewer supplies excerpts. The engine checks for tasks and evidence for every criterion. Missing coverage can stop work before coding.

### Isolation and worktrees

Two tickets can start on the same base and pass independently yet fail together. The single queue allows parallel development and integrates by queue time, breaking ties by ticket ID. By the second integration the base may already include the first change. That is why the engine tests again.

| Worktree purpose | Checkout | What the engine checks |
|---|---|---|
| `work` | Development branch | The diff is real and in scope, with no deletions, type changes, or protected files |
| `inspection` | Candidate commit | Deliverables, document pairs, and tests pass on a clean checkout |
| `integration` | Temporary merge of candidate and current base | Recheck risk, scope, tests, and admission evidence, then verify that the base is stable |

Isolation is done by the tool. The factory does not copy project files or maintain its own worktrees. `src/adapters/workspace.mjs` exports `workspaceProvider(root, config)`, providing `acquire({purpose, ref, id, attempt, out})` to obtain a worktree handle and `release(handle)` to release it by handle. `purpose` distinguishes `work`, `inspection` and `integration`. The `ref` identifies the commit or base to check out.

- When the default `runner` is `orca`, the provider defaults to native worktrees via `orca worktree create` and `orca worktree rm`, with `workspaceProvider=orca`.
- Other headless runners use `git worktree add` and `git worktree remove`, with `workspaceProvider=git`. Inspection and integration worktrees add `--detach` for existing commits.
- The configuration option `workspaceProvider` accepts `git` or `orca` to override the default choice.
- `codex exec --ephemeral` conflicts with `--worktree`, and `dsh headless` has no separate worktree option. The factory already creates worktrees via the provider, so calling these runners must not create them again.
- After a restart the persistent merge queue is recoverable. Old worktrees left by the previous process must be checked per the [runbook](operations.en.md#continuous-operation-and-recovery). Worktrees do not isolate OS permissions, and candidate code may execute before human approval. See [Check Environment](operations.en.md#configuration-and-permissions).

### Independent repair

Candidate `check` failure evidence goes to `repair`. When structured review is enabled, the engine checks evidence from the reviewer and counts issues confirmed by the gate against the same repair budget. Reviewers report observations and evidence. The engine gate triggers repairs. After a repair, the engine commits the changes and re-verifies them in a new worktree. If the candidate still fails after `maxRepairs` repairs, the ticket enters `held`. A separate role reviews the repair.

Codex and DSH start an independent process per invocation. Orca isolates roles via different bots. The same role reuses its fixed group member session across tickets and rounds. Every dispatch must re-verify the ticket and worktree. Never assume session context is cleared.

**Recovery depends on the failure stage.** Empty implementations, empty fixes, and full reversions trigger `NO_CHANGES`. Candidate check failures can trigger repair. Integration conflicts or failed integration checks lead to `held`. Runner errors typically lead to `failed`. Consult the [runbook](operations.en.md#continuous-operation-and-recovery) before restarting. Remote CI repair requires [pipeline authorization](pipelines.en.md#deliver).

### Ticket state diagram (target design)

This diagram describes the ticket lifecycle shared by the single queue and Issue pipelines. When planning and development share a ticket, authorization moves it from `planned` to `queued`. When they use separate records, the dashed edge shows a separate development ticket taking over and starting at `queued`. After verifying the handoff, the coordinator marks the original planning ticket `superseded` and records the successor ticket ID. Stage events capture execution steps and evidence.

```mermaid
flowchart TD
    Q["queued"] --> R["running"]
    R --> C["needs-clarification"]
    C -->|answers complete| Q
    R -->|Issue published| P["planned"]
    P -->|ready, same ticket| Q
    P -. separate successor .-> Q
    P -->|handoff verified| S["superseded"]

    R -->|Issue candidate| B["candidate"]
    B -->|verified, PR linked| O["pr-open"]
    R -->|human gate| H["needs-human"]
    R -->|policy allows| M["merge-queued"]
    H -->|approved| M
    H -->|rejected| J["rejected"]
    M -->|checks pass| T["pr-ready"]
    T -->|PR created| O
    T -->|base advanced| M
    M -->|acceptance and baseline| D["merged"]
    O -->|merge, acceptance, sync| D
    O -->|unmerged and rejected| J

    R -->|execution fails| F["failed"]
    R -->|gate blocks| L["held"]
    M -->|integration blocked| L
    Q -->|authorization absent| L
    F -->|retry authorized| Q
    L -->|block resolved| Q
    R -->|execution uncertain| U["quarantined"]
    B -->|verification uncertain| U
    U -->|retry after review| Q

    N["Eligible non-terminal ticket"] -->|authorized cancellation| A["cancelled"]
    N -->|verified handoff| S

    D --> Z["History"]
    J --> Z
    A --> Z
    S --> Z
```

- **Single-queue delivery.** Project policy moves the ticket to `needs-human` or `merge-queued`. During integration, the engine merges and reruns the checks. For local delivery, the engine writes `merged` after verifying the acceptance evidence and confirming that the fast-forward result is in the target baseline. For PR delivery, the ticket first enters `pr-ready`.
- **Issue pipeline delivery.** Publishing the requirement leads to `planned`. A worker can claim development only after checks on current authorization, dependencies, and eligibility. After the coordinator verifies the candidate and links a PR, the ticket enters `pr-open`. CI repair can update the candidate commit on the same PR.
- **Follow-up after a PR merge.** The ticket stays in `pr-open` until the merge, acceptance, and applicable synchronization are verified. After a remote merge, missing required acceptance evidence shows “Awaiting acceptance verification.” A local baseline or applicable Issue that still needs synchronization shows “Awaiting synchronization.” The two indicators are evaluated independently and can appear together. The ticket retains the PR and merge commit for verification and follow-up acceptance checks.
- **Troubleshooting and recovery.** Single-queue tickets in `failed` or `held` can retry under the existing conditions. In Issue pipelines, `held` waits for authorization or another blocker to clear, and `quarantined` means a lease, execution, or candidate result requires investigation. Before recovery, check for active execution or in-flight remote writes, and verify the current authorization and assignment. If a PR already exists, reconcile its result through the delivery workflow.
- **Closing and superseding a ticket.** “Eligible non-terminal ticket” in the diagram refers to a ticket that meets the closing prerequisites. Before cancellation or handoff, verify that the original execution has stopped, the old assignment can no longer publish, and any in-flight PR has a known disposition. The coordinator must first resolve uncertain remote outcomes. Closing a PR without merging provides evidence of its disposition. The authorized reason determines the terminal state. Closing a PR as part of cancellation or handoff leads to `cancelled` or `superseded`, respectively. A verified unmerged PR leads to `rejected` when the disposition confirms rejection of the delivery. A ticket with a verified merge stays on the delivery path for outstanding acceptance checks or synchronization.

#### Terminal states and archiving

| State | Entry conditions | Releases dependencies |
|---|---|---|
| `merged` | The ticket's acceptance evidence is verified and the target baseline contains the corresponding result. PR delivery also requires verification of the remote merge and synchronization of the local baseline. Issue pipelines also require Issue synchronization | Yes |
| `rejected` | The authorized disposition rejects the delivery, based on the operator's decision for the current candidate or on verification that the associated PR closed without merging and that this closure constitutes rejection | No |
| `cancelled` | An authorized operator terminates the ticket, and the coordinator verifies the disposition of execution, leases, and associated PRs | No |
| `superseded` | The successor and the scope it takes over have been verified, the old ticket meets the closing prerequisites, and the successor ID has been persisted | No |

The board archives only these four persisted states. A dependency is released when its referenced ticket reaches `merged`. Moving a dependency to a successor requires explicitly updating the reference and waiting for that ticket to merge. Terminal tickets cannot be reopened or retried in place. Continuing the same requirement creates a new ticket. In Issue pipelines, a fresh authorization generation for the same Issue can also create a new ticket. The original ticket and evidence remain queryable.

## Data model

### Current records and identities

| Record | Identity and responsibility |
|---|---|
| Ticket | Identified by `id` within a project. Records the ticket's `state`, `stage`, dependencies, attempts, and delivery information. The SQLite backend stores tickets and database events in `state.db`. The legacy file backend stores tickets in `queue/<id>.json` |
| Execution attempt and check round | `attempt` identifies one execution attempt of a ticket and `round` identifies a check round within that attempt. Execution evidence is stored by ticket and attempt |
| Issue scheduler job | `control.db` tracks the current job by `issue.key` within a project. The authorization `generation`, Issue revision, and assignment `fence` identify the current authorization and assignment. A candidate receipt links the development ticket ID, candidate commit, and check evidence. The coordinator attaches the PR separately |
| Ticket history annotation | SQLite projects can use `board-history.json` to annotate a successor, delivery through a PR, pending acceptance, or closure. The ticket view also derives history annotations from Issue and scheduler progress. Annotations affect grouping in the console and dashboard. The original state comes from the ticket record |

See [storage](storage.en.md) for project identity, storage location, and migration from the file backend. The Issue state, scheduler job `state`, and ticket `state` record platform status, scheduling progress, and the ticket lifecycle respectively. An Issue can have several authorization generations and can be linked to multiple tickets.

### Evidence

Run `factory storage status` and substitute the returned `dir` for `<state>`. An `attempt` identifies a run of the ticket. A `round` identifies a check within it. For example, if a candidate passes after one repair, compare `0-check.json` with `1-check.json`.

Evidence for each attempt is written to `<state>/runs/<id>/<attempt>/` as execution progresses.

- `events.jsonl` records stages. The file `workspaces.jsonl` records worktrees. Check `error.json` on exceptions.
- `<round>-<role>.json` saves the role's raw output and commit. `<round>-check.json` and `<round>-integration-check.json` save check commands, commits, results and truncated output.
- `policy.json` binds policy results to the ticket, attempt, base, candidate branch, commit, and current specification and technical tasks. It records digests of configuration and check and review files. Before proceeding, the engine verifies the phase, binding, and process result of candidate and integration checks. Human decisions are saved separately in `human.json`.

The Issue pipeline stores [criterion-level acceptance](pipelines.en.md#acceptance) in `<state>/acceptance/`. The index binds the PR, source branch, candidate commit, integration base, Issue revision, readiness generation, assignment fence, and check policy. The record contains the computed integration tree, process results, and applicable manual verification for each criterion. Final synchronization checks the actual merged tree. Model reviews and repairs still use their own records.

Orca records each group dispatch's role, round, marker and available scheduling/receipt identifiers in `room.jsonl` in the same directory. Full prompts are stored in local temporary files. Group messages carry only the task summary, file reference and dispatch marker. Receipts must come from the member session of that dispatch. Association conflicts stop the flow.

### Terminal records and consistency (target design)

A ticket is identified by its project ID and ticket ID. The ticket record stores its lifecycle `state`. Execution attempts and check rounds continue to retain their own results. Publication, acceptance follow-up, and synchronization progress are recorded as delivery information. A terminal-state event must record the reason, time, source of the decision, and verifiable evidence references. Recording `merged` requires verifying the applicable acceptance and delivery results. For a PR merge, the evidence must link the repository, target branch, PR, verified candidate, and merge commit. For other terminal states, retain the decision and disposition evidence for the actual associations, such as confirmation that a PR closed without merging. A supersession event must reference the successor within the same project and the scope it takes over. Self-references and cycles are invalid.

The engine or scheduler checks the ticket ID and expected current state, then verifies the identities involved in the transition. In Issue pipelines, transitions involving an Issue check its identity and revision. Transitions involving authorization check its generation. Transitions involving claimed work check its assignment `fence`. A ticket in `planned` or `queued` before a claim needs no assignment fence. A transition involving an existing or proposed PR association must verify that the PR belongs to the ticket's delivery. Receipts from an old assignment cannot overwrite newer state.

SQLite writes the terminal state and its event in one transaction. The remote merge, local baseline, and Issue synchronization are outside that transaction, so the result of each step must remain verifiable. After a partial failure, resume from confirmed results. Submitting the same terminal event again must be idempotent. Conflicting evidence awaits verification. A dependency binds to a ticket ID within the project or to an immutable identifier that resolves to that ticket alone. A new authorization for the same `issue.key` does not change the target of an existing dependency. Dependent work is eligible for a claim under the scheduler's rules only after the target ticket's `merged` state is durable. A scheduler job's `done` cannot release it early.

The board uses the same ticket state for its list, details, filters, and counts. History contains terminal tickets in the project or project selection, and the current list contains the other tickets. Details can show the successor relationship, delivery evidence, and previous execution states.

### Migrating existing tickets (target design)

An authorized operator pauses writers, takes a backup, and checks tickets, scheduler records, and delivery evidence. Projects using the legacy file backend first [migrate to SQLite](storage.en.md#migration). Persisted `merged` and `rejected` outcomes carry over as migration inputs. For the remaining records, when delivery uses a PR, first check the associated PR's actual remote merge result and verify the association with the ticket, verified candidate, repository, and target branch. These checks also apply when a matching scheduler job is `done` or the delivery PR is recorded separately. For local delivery, verify the ticket's fast-forward result. Route tickets with verified merges through delivery first, then add state transition events under the following conditions.

| Legacy record or evidence | Ticket state after migration |
|---|---|
| Delivery result, acceptance, target baseline, and applicable synchronization are verified | Write `merged` |
| The PR is verified as the ticket's delivery and has merged, with acceptance or synchronization pending | Migrate the ticket to `pr-open` and record the pending items. Keep it in the current list until the required evidence is complete |
| An authorized decision rejecting the current candidate is verified, or the associated PR is verified closed without merging and the authorized disposition is confirmed to reject the delivery | Record the rejection decision and any applicable evidence of the PR disposition, then write `rejected` |
| The PR is verified as the ticket's delivery and remains open | Migrate the ticket to `pr-open` and continue tracking the PR in the current list. Evaluate pending acceptance and synchronization after confirming the merge |
| A documented successor took over the work, and verification confirms that the original ticket did not merge | Verify the scope and closing prerequisites, write `superseded`, and record the successor ticket ID |
| A documented, authorized cancellation exists, and verification confirms that the ticket did not merge | Verify the disposition of execution, leases, and PRs before writing `cancelled` |
| Only a legacy history annotation exists, delivery ownership or the disposition reason is unclear, or the evidence is insufficient or conflicts | Preserve the original non-terminal state and keep the ticket in the current list pending verification |

`board-history.json` is an input to verification. A matching Issue number, a later commit timestamp, or a PR number by itself is insufficient evidence of a handoff or delivery. Migration must preserve the original ticket IDs, attempts, and evidence. Verify terminal states, history membership, and dependency handling. Repeating the migration must leave the event history free of duplicates.

## Extensions and platform adapters

Platform-specific behavior is concentrated in plugin generation, project installation, and role execution. The shared CLI still coordinates the workflow. The plugin’s `workflow.json` lets maintainers verify the installed workflow and role mapping. Approval advice uses separate provider adapters.

### Platform adapters

The table lists extension points by responsibility. For the files and entry points available after installation, see [build and install](operations.en.md#build-and-install).

| Module | Responsibility |
| --- | --- |
| `src/adapters/targets.mjs` | One renderer per platform that renders the team and contract into that platform's native files. Also handles file projection during install |
| `src/adapters/native.mjs` | Generates each platform's native plugin descriptor, `package.json`, skills and sidebar entry |
| `src/adapters/dsh.mjs` | Generates the DSH bundle's `cordis.patch.yml` and registers the project package into the DSH profile via `dsh plugin --profile <profile> add link:<directory>` |
| `src/adapters/panel.mjs` | Generates the Orca static sidebar page showing roles, workflow and common commands only. It never requests the host or the network |
| `src/adapters/runners.mjs` | Builds per-platform CLI invocation arguments from `runner` and `runners` |
| `src/build.mjs` | Native plugin build. Renders one plugin bundle per platform under `dist/orca`, `dist/codex`, `dist/dsh` from `teams/<team>.json`. Output is deterministic and never overwrites files not generated by this tool |
| `src/install.mjs` | Preflight and hash recording before install. Writes the temporarily built plugin bundle to `.factory/tools/<platform>/`, refuses to overwrite locally edited or unmanaged files, and records writes in `.factory/installs/<platform>.json` |
| `src/update.mjs` | Updates project platforms and bound bots from install records. It rebuilds from the current CLI source, or with `--latest` fetches the new CLI from npmjs and lets it continue. Keeps the installer's preflight and conflict refusal, and never creates new groups |
| `src/productivity.mjs` | Ticket kind contract `acceptance` and `ticketKind`, validates `--kind`. The function `deliveryPrompt` appends the corresponding read-only manuals to role prompts. The function `inspectDelivery` performs static evidence checks for skill, MCP and README deliveries |
| `src/invoke.mjs` | Writes role and permission prompts, chooses a separate process or Orca native group by `runner`, and checks that the reply belongs to this dispatch |
| `src/orca.mjs` | Generates temporary task files and dispatch markers, dispatches to native group roles, and waits for and verifies the final reply |
| `src/adapters/orca-room-post.mjs` | Checks the bot owner's Home and group member session, and asks Home to schedule a one-off group automation for this bot |
| `src/adapters/orca-room-store.mjs` | Read-only verification of the seven seats of the local native group. Matches replies in raw group messages by dispatch marker, automation record, bot and seat |

### Extending with a New Platform

1. Register the platform adapter in `src/adapters/targets.mjs` and provide `render`, which returns a list of `{ path, content, mode }`. Reuse existing render functions and `ctx`. Do not copy `workflow.json`. Put native plugin descriptors and skills in `src/adapters/native.mjs`. `src/install.mjs` installs the bundle under `.factory/tools/<platform>` and calls the adapter's `project` to plan where platform-specific files go. The installer calls `isRoleFile` to identify the platform's role files when retiring obsolete managed files.
2. If the new platform needs its own worktree mechanism, add a `workspaceProvider` option in `src/adapters/workspace.mjs` implementing `acquire` and `release`. Do not bypass the engine to create directories yourself.
3. If the new platform needs an independent invocation method, add a `runner` branch in `src/adapters/runners.mjs` passing role permissions and prompts. Model replies are only evidence and never control the workflow.
4. Reuse the shared `factory` CLI. Do not copy `src/` or `bin/` into `dist/<platform>`.
5. Generate artifacts with `factory build`, run `npm run check`, then preview installation in the target project with `--dry-run`.

### Approval Advice Providers

`src/approval.mjs` manages advice policy and keeps advice receipts separate from approval evidence. Advice providers operate independently of native platform providers. The factory captures keys, removes them from the environment, and redacts risk data using an allowlist. Each `POST` uses Bearer authentication, rejects redirects, times out after 10 seconds, and limits the response to 64 KiB. `src/system-one.mjs` preserves the legacy interface.

To add a provider for [approval advice](operations.en.md#approval-advice), follow these steps.

1. Create an adapter in `src/adapters/approval/`. Set a fixed `endpoint` to an HTTPS URL without a username, password, query, or fragment. The `keyEnv` must name an environment variable unique to the provider. The name starts with an uppercase letter, contains only uppercase letters, digits, or underscores, and ends with `_API_KEY`.
2. Implement `build(model, state)` to construct the request body and `parse(json)` to validate the provider’s response and return `{ model, probability }`. Reuse `noul.mjs` for compatible formats.
3. Statically register the trusted adapter in `src/adapters/approval/registry.mjs`. Project configuration can select a registered provider but cannot supply a URL or load a script.

### Extension boundaries for the ticket lifecycle (target design)

New execution platforms or delivery adapters follow the [ticket state diagram and archiving rules](#ticket-state-diagram-target-design). Adapters return the execution results or delivery evidence needed by the engine and scheduler. Adapter-specific status can support troubleshooting. The engine or scheduler responsible for the transition verifies and writes the ticket’s terminal state.
