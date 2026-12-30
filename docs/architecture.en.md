# Software Factory architecture

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[Overview](#overview) · [System architecture](#system-architecture) · [Key workflows](#key-workflows) · [Issue pipelines](#pipelines) · [Data model](#data-model) · [Extensions and platform adapters](#extensions-and-platform-adapters)

## Overview

Software Factory uses the shared `factory` CLI to coordinate specification, development, independent checks, and delivery. A project can run a single queue or use Issues to separate planning, development, and delivery into three pipelines. Both modes share specification checks and development logic, with distinct handoffs and completion evidence.

This guide is for maintainers and integrators. It covers component responsibilities, ticket workflows, persistence boundaries, and platform adapters. To trace an Issue, use the [pipeline handoff table](#pipelines) to identify the authorization and evidence needed for the next step.

Sections marked “target design” describe the proposed approach to archiving tickets. Today, Issue pipelines release dependencies when a scheduler job reaches `done`. The proposed design requires the corresponding ticket to reach `merged`.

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

The console refreshes summaries and requests details when an operator opens a ticket. The separate monitoring dashboard requests aggregates for a time window and loads dispatch records by page. Both use local read-only endpoints. Older clients can still read the full snapshot at `/api/board`. The monitoring link can point to an external dashboard. See [monitoring data sources](#monitoring).

### Local process locks

The single queue, pipeline scheduler, and storage maintenance share the [process lock implementation](../src/process-lock.mjs). Acquisition publishes the PID and a random identifier in one symlink operation. Recovery checks that both the owner and any process already recovering the same lock have exited. Live processes and processes whose exit cannot be confirmed remain protected. A short SQLite write transaction serializes recovery and releases when the process exits. An atomic rename replaces the owner and consumes the recovery marker, so the next call can retry an interrupted recovery. Linked Git worktrees share the recovery mutex file in the common Git directory.

### Stages and permissions

The [team template](../teams/standard.json) defines responsibilities. In the [workflow contract](../src/contract.mjs), `WORKFLOW` describes stage order, `permissionFor` sets role permissions, and `botMap` supplies default names. Inspect the current mapping with `factory workflow`.

- **Planning is read-only.** Even when the fixer handles `spec-fix`, it can only return a revised specification. Progress depends on [specification checks](../src/spec-schema.mjs) and project workflow.
- **The engine owns commits.** Only implementation roles `build` and `repair` can write the assigned worktree. Roles cannot commit or change branches. The engine verifies the branch, HEAD, and cleanliness of read-only worktrees.
- **Review and approval are separate.** The `review` role records concerns. The `approve` role can organize evidence on request and has no approval authority. Pipeline advice can only [escalate review requirements](#deliver).

### Component responsibilities for terminal-state archiving (target design)

The engine and pipeline scheduler verify their respective transitions and commit state and events through ticket storage. The ticket record is the authoritative source for the lifecycle shown on the board. Scheduler jobs, Git, and the Issue platform supply evidence for transitions. The board determines archive eligibility from the persisted ticket state. Workers and reviewers submit execution results or evidence. When a human decision is required, an authorized operator makes the decision. The engine or pipeline scheduler then verifies and persists the corresponding transition.

## Key workflows

### Workflow core

```mermaid
flowchart TD
    S["Specification verified"] -->|Single queue| W["Implement, check and review"]
    W --> G["Apply policy and integrate serially"]
    G -->|Fast-forward or merge PR and sync| M["Ticket: merged"]
    S -->|Planning| P["Publish Issue. Ticket: planned"]
    P --> I["Operator grants factory:ready"]
    I -->|Development| C["Lease job, implement and submit candidate"]
    C --> R["Scheduler verifies candidate and links PR or MR"]
    R -->|Delivery| D["Verify merge grant, checks and acceptance"]
    D --> B["Verify merge and sync base and Issue"]
    B --> T["Job: done"]
```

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
- After a restart the persistent merge queue is recoverable. Before releasing old worktrees, check the previous process and its assignments. Worktrees do not isolate OS permissions. Candidate code may execute before human approval.

### Independent repair

Candidate `check` failure evidence goes to `repair`. When structured review is enabled, the engine checks evidence from the reviewer and counts issues confirmed by the gate against the same repair budget. Reviewers report observations and evidence. The engine gate triggers repairs. After a repair, the engine commits the changes and re-verifies them in a new worktree. If the candidate still fails after `maxRepairs` repairs, the ticket enters `held`. A separate role reviews the repair.

Codex and DSH start an independent process per invocation. Orca isolates roles via different bots. The same role reuses its fixed group member session across tickets and rounds. Every dispatch must re-verify the ticket and worktree. Never assume session context is cleared.

**Recovery depends on the failure stage.** Empty implementations, empty fixes, and full reversions trigger `NO_CHANGES`. Candidate check failures can trigger repair. Integration conflicts or failed integration checks lead to `held`. Runner errors typically lead to `failed`. Check the [execution evidence](#evidence) before retrying. Remote CI repair requires [pipeline authorization](#deliver).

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

<a id="pipelines"></a>

## Issue pipelines

With `pipelines` enabled, planning hands off the specification through an Issue. Development delivers a candidate through a PR or MR. Delivery verifies acceptance, the merge, and synchronization. A planning ticket at `planned` has a published Issue. The scheduler still needs to verify readiness, dependencies, and team capacity.

| Pipeline | Where to look | Handoff condition |
|---|---|---|
| Planning | Query the local ticket ID, for example with `factory spec show APP-128` | Planning publishes an Issue and records its remote number |
| Development | Match the Issue number to `key`, `state`, and `reason` in `factory pipeline status` | The scheduler verifies the candidate and links the PR or MR |
| Delivery | Check remote checks, approvals, and delivery scan results by PR or MR number | The local base contains the merge, applicable acceptance passes, and the Issue is synchronized. The job reaches `done` |

[Configure](#setup) · [Authorize development](#ready) · [Verify delivery](#deliver) · [Verify acceptance](#acceptance) · [Recover a job](#recovery) · [Use multiple machines](#workers) · [Monitoring](#monitoring)

<a id="setup"></a>

### Project configuration and trust boundaries

In a dedicated trusted clone, merge the following fields into `.factory/config.json`, preserving the base, checks, and protected paths. Substitute your repository and operator accounts. For GitLab, set both providers to `glab`. Omit `pipelines.teams` to use the project team.

~~~json
{
  "issues": {"provider": "gh"},
  "delivery": {"mode": "pull-request", "autoMerge": false},
  "pipelines": {
    "provider": "gh", "repository": "example/project",
    "operators": ["release-owner"], "readiness": "manual", "pollSeconds": 60,
    "delivery": {"escalation": "none"},
    "teams": [{"name":"web","agent":"codex","capacity":1,"capabilities":["js"]}]
  }
}
~~~

The example sets `autoMerge` to `false`. Development can still push branches, open requests, and update labels. Delivery scans require a separate opt-in. The polling interval `pollSeconds` defaults to 60 seconds and accepts 5 through 3600.

Check the following before starting.

1. Commit policy to `baseBranch`. Use a clean worktree with both `origin` URLs pointing to the configured github.com or gitlab.com repository. After a policy change, stop services, synchronize all clones, and restart.
2. Run `git pull --ff-only` to update the base. If that fails, compare the branches and preserve local changes.
3. Create the authorization labels `factory:ready`, `factory:merge`, and `factory:repair` and the status labels `factory:in-progress`, `factory:in-review`, `factory:blocked`, and `factory:merged`.

#### Developing the factory itself

Workers receive the project's path restrictions before planning, implementation, and repair. The engine still checks the actual diff. Changes matching `protectedPaths` are blocked before PR creation, even with human review.

This repository lists the CLI entry point and selected planning and development files in the shared configuration `.factory/config.json` under `merge.humanPaths`. The factory can open PRs for those changes. Delivery requires an independent reviewer's approval of the current commit. Ordinary author and delivery account approvals are excluded. The owner exception is described below. The adapters directory, scheduler, merge policy, and approval modules remain protected. This repository allows 90 minutes per worker invocation. Other projects retain their defaults.

This repository enables `pipelines.delivery.reviewEvidence`. Review records observations and gaps for each criterion on the candidate. Missing coverage, unimplemented behavior, malformed reports and medium or high severity findings require repair. Work stops when the budget runs out. Identify checks requiring a human environment explicitly. Delivery independently verifies [criterion-level acceptance records](#acceptance).

On GitHub, enable `pipelines.delivery.ownerSelfReview` explicitly to let a PR author who is both a registered operator and the personal repository owner or an active organization owner submit a Comment review under Files changed. The owner must personally check the current commit and enter only `factory:owner-approve <head>` with its 40-character ID. Only the author's latest review counts. Conversation comments, older commits and repository admin privileges alone are insufficient. GitHub approval counts, unresolved threads, protected paths and required checks still apply.

<a id="ready"></a>

### Publication and development authorization

Use `factory context` for the index and `factory knowledge read 1 path/to/detail.md` for a scoped read from the first source.

Both `factory planning run` and `factory run` perform [specification checks](../src/spec-schema.mjs) and leave the ticket at `planned` after publication. Use `factory planning run --watch` for continuous intake. Alternatively, create an Issue directly on the platform with a title and a body like this one.

~~~text
Type: feat
Goal: Let store staff find orders by date
Scope: Add a date range to the order list
Acceptance: A one-day range includes all orders placed that day
Priority: P1
Team: web
Capabilities: js
Depends on: none
~~~

This example selects the team and capability configured above. Priority runs from `P0` to `P3` and defaults to `P2`. List dependencies by Issue number in the same repository, such as `#12, #19`. Each Issue maps to one development job that can contain subtasks.

**Have an operator mark the final revision ready.** Only accounts listed in `operators` may grant `factory:ready`. If the title, body, or routing changes, remove the label, review the revision, and reapply it. A visible label alone does not establish a current grant.

| Mode | Action | What to check |
|---|---|---|
| Inspect eligibility | Run `factory scan` to refresh local records while no scheduler is running | Inspect the snapshot with `factory pipeline status` and read any authorization errors |
| Run one batch | `factory development run` scans and runs one batch and can write to the remote | Check the assigned team, commit, and request number |
| Keep developing | `factory start` scans and schedules continuously | Check status in another terminal. Planning runs separately |

<a id="deliver"></a>

### Delivery gates and dependency resolution

The [delivery scan](../src/delivery.mjs) verifies authorization and checks for each candidate commit. Review branch protection before enabling delivery writes. Commit `delivery.autoMerge` set to `true` at the top level. The running service then polls delivery. **`factory delivery scan` performs a delivery pass** and may write to the remote.

1. **Authorization and checks.** An operator must grant `factory:merge`, including for requests created by people. The factory checks the candidate commit, base, protections, continuous integration (CI), and platform approvals. Factory PRs using structured reviews also require criterion-level acceptance. Other requests use the merge queue or serial delivery according to platform capabilities.
2. **Risk review.** Set `pipelines.delivery.escalation` to `none`, `decision`, or `agent`. The decision service uses `approval` and escalates at or above the threshold. Timeouts and invalid responses also require human review. Results can be reused for the same candidate, base, and policy. Advice can only add review requirements.
3. **CI repair.** Automatic repair requires a registered factory branch, failed CI, merge authorization, and `factory:repair`. Checks, review, and remote revision verification precede a push. Manual requests, conflicts, authorization changes, or exhausted budgets stop automatic repair.
4. **Base synchronization.** For `awaiting-base`, run `git pull --ff-only` on the scheduler’s base branch and wait for another delivery scan. For `awaiting-acceptance`, verify the [acceptance evidence](#acceptance) for the actual merged tree. The linked job becomes `done` after the base contains the merge commit, applicable acceptance passes, and the Issue is synchronized. Its dependents can then be claimed.

<a id="acceptance"></a>

#### Verify individual acceptance criteria

For a registered factory PR using `pipelines.delivery.reviewEvidence`, check the PR, `head`, and Issue `revision` from `factory pipeline status` and synchronize the protected target branch. Delivery scans collect evidence for new candidates with configured commands. You can also collect or rerun evidence with `factory pipeline acceptance <PR> <head> <base> <Issue revision>`. The engine computes the integration tree, runs the engineering check and criterion-level commands in isolated worktrees, and records process exits. Declare criterion IDs as separate entries, such as `- AC1: Export contains all order columns`. Unnumbered criteria are covered under `scope`.

An operator registers automated acceptance commands in the trusted base's `.factory/config.json`. The top-level `acceptanceChecks` maps an Issue `key` to an entry with `revision` and `criteria`, which maps criterion IDs to argument arrays. One example is `"criteria": {"AC1": ["node", "--test", "test/order-export.test.mjs"]}`. The operator verifies that the command's assertions cover the criterion. Criteria without commands require manual testing by an authorized project operator. After testing, append `--verified AC2 --reason '<action and observed result>'` and confirm in a local interactive terminal. Each manual record is bound to the candidate, requirement, and base. Repair and rerun a failed automated criterion.

| Evidence | Factory action |
|---|---|
| All criteria pass for the current candidate, Issue revision, and integration base | Proceed to the platform checks and merge authorization gate |
| An engineering check or criterion command fails | Block delivery and recheck after repairing the failure |
| Evidence or manual verification is missing, or the head or base has changed | Wait for fresh evidence. A currently authorized repair or acceptance run can use the original PR |
| Issue revision or readiness changes | Stop delivery until an operator reviews the requirement and marks it ready again |
| The platform requires a merge queue or train | An operator handles the native queue and verifies the actual merge afterward. A fixed-base receipt cannot verify a future combined tree |
| The PR is already merged and the actual merge tree lacks evidence | Keep acceptance and dependencies pending. Synchronize the local base, then collect evidence with the merge commit's first parent as `<base>` |

Single-queue projects can configure the same `acceptanceChecks` for a ticket ID. Use `planning.gate.digest` as its `revision` and cover every criterion in that specification. The engine runs the commands at candidate and integration checks. An old `merge-queued` ticket missing its specification, technical tasks, or current check receipt is held. Use `factory retry` to collect evidence under the current rules.

#### Repair acceptance gaps on the original PR

For GitHub projects using structured reviews, verify that the Issue is still ready and unchanged. An operator must grant both `factory:merge` and `factory:repair` on the registered PR. Sync the trusted base on the coordinator and run `factory pipeline repair <PR> <head> <path>`. Use a private file with mode 0600 containing reproduction steps and missing acceptance criteria. Keep credentials out. Green CI is eligible. Separate repair authorization lets an existing PR missing acceptance records get a new candidate. Verify that candidate's criteria before delivery.

The repair worker integrates the base and resolves conflicts in an isolated worktree. Tests and independent review must pass before fast-forwarding the original branch. The default budget is three rounds. Set `pipelines.delivery.reviewRounds` to a value from 1 to 5. Check and review the new commit again. For a GitHub branch update the factory verifies both parents and recomputes the conflict-free merge tree locally. Rebases and extra edits are ineligible.

On local test failure the check receipt retains up to ten matching tracked test locations for the next repair attempt. It omits assertion contents and raw output. After the round budget runs out, the command returns a local `checkpoint` commit. An operator can inspect the results, update the feedback and append `--resume <SHA>` to the command. Only inspected local repairs for that PR and the same remote head qualify. The factory integrates the latest base in a fresh worktree. Uncommitted changes, test results and approvals do not carry over. Each new attempt requires fresh authorization, scope checks, tests and independent review.

#### Maintainer proposals

Regular `protectedPaths` remain unchanged. An operator may append `--maintenance` to a resume command only when merged project policy `pipelines.delivery.maintenanceProposal` pins a GitHub PR, source commit, Issue, Owner and exact filenames. Select from a fixed set of publishing, remote handoff, repair and specification source files. In `teams/standard.json` only the `description` fields for `spec` and `tech` may change. The engine compares all other fields and rejects edits to prompts or other roles. Directories and wildcards are invalid. Authorization, protection and delivery rules must remain intact. Retain both grants. Stop and check if the content, branch, base or grants change.

When listed, `src/shared-skills.mjs` and `src/adapters/targets.mjs` allow only in-place edits to four specification guidance strings and appending research to the CLI type list. The engine checks the original lines, plain text format, read-only boundary and assignment format precedence. It rejects expressions, line breaks, permission changes and other generator edits. The Owner must still review the meaning and generated output.

The factory must produce the proposal. Delivery requires matching original authorization, candidate, test and independent review receipts. The designated Owner must personally review this exact commit using the self-review procedure above. Ordinary approvals, old reviews and labels cannot replace this confirmation. Platform checks and blocking feedback still apply. The current grant covers only #33. Other PRs retain all project protections.

<a id="recovery"></a>

### Job states and recovery

**CI could not acquire a runner.** For a GitHub PR authorized for merge with cancelled required checks and all other required checks passing, the delivery scan verifies the current workflow, commit, branch, and PR. It reruns a job only when GitHub Actions explicitly reports that no hosted runner acquired it, no steps ran, and the workflow failed. For a batch, every unsuccessful job in the same attempt must meet these conditions. Ordinary cancellations and test failures are excluded. The limit is one retry per job and three jobs per commit on the same PR. For `retry-unconfirmed`, check Actions for a new attempt before submitting again.

Read `factory pipeline status`. The `key` identifies a job and `fence` identifies the assignment. An expired assignment cannot submit a result even for the same job.

| State | First check |
|---|---|
| `held` | Read `reason` and verify the Issue content, operator, and time of authorization |
| `queued` | Check dependencies, team, capabilities, free capacity, and base |
| `leased` | A worker claimed the job. Check its heartbeat and worktree before considering another run |
| `candidate` | Check verification and `pr`. Inspect any linked request on the remote |
| `quarantined` | For an expired lease, failed verification, or uncertain outcome, inspect worktrees, commits, and remote requests |

When an Issue has both `factory:ready` and `factory:blocked`, inspect the latest attempt. The console's ticket details identify protected path violations and build timeouts while hiding paths and raw errors. Run `factory status` on the worker to identify the attempt, then inspect the retained worktree. Ask a maintainer to handle changes that require editing files in `protectedPaths`. After a timeout, confirm the original process has exited.

Stop the scheduler before manual recovery. Only jobs in `quarantined` or `candidate` accept `factory pipeline retry <key> <fence>` or `factory pipeline cancel <key> <fence>` for the current assignment. Retry requires valid authorization and no attached PR. Reconcile uncertain remote writes before submitting again.

<a id="workers"></a>

### Distributed scheduling and leases

Run one scheduler per project. Have all workers connect to it. Separate schedulers cannot coordinate competing claims on the same pool. `control.db` tracks leases, heartbeats, fencing and candidates. Back up the durable directory shown by `factory storage status` and stop the old instance before failover. There is no cross-scheduler lock.

Run `factory start --scheduler --roster /private/workers.json`. Each object in the roster array has `id`, `token` and `teams`. Use the project team format and a unique, long random token. A loopback client runs `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`. Use absolute paths outside the repository and `0600` permissions for roster, token and private key. For remote hosts configure `--host`, `--cert` and `--key` and connect over HTTPS.

Use trusted machines and code. Native worktrees cannot isolate OS permissions. The scheduler reconstructs a candidate from a single-commit patch. Keep the payload below 1 MiB. Install the runner on the scheduler too, since it checks and reviews the candidate in a separate worktree before publication.

<a id="monitoring"></a>

### Monitoring data sources

Point `OTEL_EXPORTER_OTLP_ENDPOINT` to an OTLP/HTTP receiver. Set `FACTORY_PROMETHEUS_URL` for `factory web` to also show stage execution totals from the past 48 hours in the [monitoring dashboard](#factory-query-service). Convert deltas to cumulative series in the backend. Totals span projects on the same backend. Unknown usage stays absent.

Test both a working receiver and an unreachable endpoint. Telemetry helps compare duration and sample coverage and cannot authorize merges.

## Data model

### Current records and identities

| Record | Identity and responsibility |
|---|---|
| Ticket | Identified by `id` within a project. Records the ticket's `state`, `stage`, dependencies, attempts, and delivery information. The SQLite backend stores tickets and database events in `state.db`. The legacy file backend stores tickets in `queue/<id>.json` |
| Execution attempt and check round | `attempt` identifies one execution attempt of a ticket and `round` identifies a check round within that attempt. Execution evidence is stored by ticket and attempt |
| Issue scheduler job | `control.db` tracks the current job by `issue.key` within a project. The authorization `generation`, Issue revision, and assignment `fence` identify the current authorization and assignment. A candidate receipt links the development ticket ID, candidate commit, and check evidence. The coordinator attaches the PR separately |
| Ticket history annotation | SQLite projects can use `board-history.json` to annotate a successor, delivery through a PR, pending acceptance, or closure. The ticket view also derives history annotations from Issue and scheduler progress. Annotations affect grouping in the console and dashboard. The original state comes from the ticket record |

The Issue state, scheduler job `state`, and ticket `state` record platform status, scheduling progress, and the ticket lifecycle respectively. An Issue can have several authorization generations and can be linked to multiple tickets.

### Evidence

Run `factory storage status` and substitute the returned `dir` for `<state>`. An `attempt` identifies a run of the ticket. A `round` identifies a check within it. For example, if a candidate passes after one repair, compare `0-check.json` with `1-check.json`.

Evidence for each attempt is written to `<state>/runs/<id>/<attempt>/` as execution progresses.

- `events.jsonl` records stages. The file `workspaces.jsonl` records worktrees. Check `error.json` on exceptions.
- `<round>-<role>.json` saves the role's raw output and commit. `<round>-check.json` and `<round>-integration-check.json` save check commands, commits, results and truncated output.
- `policy.json` binds policy results to the ticket, attempt, base, candidate branch, commit, and current specification and technical tasks. It records digests of configuration and check and review files. Before proceeding, the engine verifies the phase, binding, and process result of candidate and integration checks. Human decisions are saved separately in `human.json`.

The Issue pipeline stores [criterion-level acceptance](#acceptance) in `<state>/acceptance/`. The index binds the PR, source branch, candidate commit, integration base, Issue revision, readiness generation, assignment fence, and check policy. The record contains the computed integration tree, process results, and applicable manual verification for each criterion. Final synchronization checks the actual merged tree. Model reviews and repairs still use their own records.

<a id="orca-run"></a>

Orca records each group dispatch's role, round, marker and available scheduling/receipt identifiers in `room.jsonl` in the attempt directory. Full prompts are stored in local temporary files. Group messages carry only the task summary, file reference and dispatch marker. Receipts must come from the member session of that dispatch. Association conflicts stop the flow. If scheduling fails, compare dispatch records with native Orca automation records and group messages. Confirm the previous schedule has stopped to avoid duplicate dispatches.

### Terminal records and consistency (target design)

A ticket is identified by its project ID and ticket ID. The ticket record stores its lifecycle `state`. Execution attempts and check rounds continue to retain their own results. Publication, acceptance follow-up, and synchronization progress are recorded as delivery information. A terminal-state event must record the reason, time, source of the decision, and verifiable evidence references. Recording `merged` requires verifying the applicable acceptance and delivery results. For a PR merge, the evidence must link the repository, target branch, PR, verified candidate, and merge commit. For other terminal states, retain the decision and disposition evidence for the actual associations, such as confirmation that a PR closed without merging. A supersession event must reference the successor within the same project and the scope it takes over. Self-references and cycles are invalid.

The engine or scheduler checks the ticket ID and expected current state, then verifies the identities involved in the transition. In Issue pipelines, transitions involving an Issue check its identity and revision. Transitions involving authorization check its generation. Transitions involving claimed work check its assignment `fence`. A ticket in `planned` or `queued` before a claim needs no assignment fence. A transition involving an existing or proposed PR association must verify that the PR belongs to the ticket's delivery. Receipts from an old assignment cannot overwrite newer state.

SQLite writes the terminal state and its event in one transaction. The remote merge, local baseline, and Issue synchronization are outside that transaction, so the result of each step must remain verifiable. After a partial failure, resume from confirmed results. Submitting the same terminal event again must be idempotent. Conflicting evidence awaits verification. A dependency binds to a ticket ID within the project or to an immutable identifier that resolves to that ticket alone. A new authorization for the same `issue.key` does not change the target of an existing dependency. Dependent work is eligible for a claim under the scheduler's rules only after the target ticket's `merged` state is durable. A scheduler job's `done` cannot release it early.

The board uses the same ticket state for its list, details, filters, and counts. History contains terminal tickets in the project or project selection, and the current list contains the other tickets. Details can show the successor relationship, delivery evidence, and previous execution states.

### Migrating existing tickets (target design)

An authorized operator pauses writers, takes a backup, and checks tickets, scheduler records, and delivery evidence. Projects using the legacy file backend first [migrate to SQLite](../src/storage-admin.mjs). Persisted `merged` and `rejected` outcomes carry over as migration inputs. For the remaining records, when delivery uses a PR, first check the associated PR's actual remote merge result and verify the association with the ticket, verified candidate, repository, and target branch. These checks also apply when a matching scheduler job is `done` or the delivery PR is recorded separately. For local delivery, verify the ticket's fast-forward result. Route tickets with verified merges through delivery first, then add state transition events under the following conditions.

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

The table lists extension points by responsibility.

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

To add a provider for approval advice, follow these steps.

1. Create an adapter in `src/adapters/approval/`. Set a fixed `endpoint` to an HTTPS URL without a username, password, query, or fragment. The `keyEnv` must name an environment variable unique to the provider. The name starts with an uppercase letter, contains only uppercase letters, digits, or underscores, and ends with `_API_KEY`.
2. Implement `build(model, state)` to construct the request body and `parse(json)` to validate the provider’s response and return `{ model, probability }`. Reuse `noul.mjs` for compatible formats.
3. Statically register the trusted adapter in `src/adapters/approval/registry.mjs`. Project configuration can select a registered provider but cannot supply a URL or load a script.

### Extension boundaries for the ticket lifecycle (target design)

New execution platforms or delivery adapters follow the [ticket state diagram and archiving rules](#ticket-state-diagram-target-design). Adapters return the execution results or delivery evidence needed by the engine and scheduler. Adapter-specific status can support troubleshooting. The engine or scheduler responsible for the transition verifies and writes the ticket’s terminal state.
