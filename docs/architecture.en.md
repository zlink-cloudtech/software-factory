# Software Factory architecture

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[1 System boundary](#context) · [2 Components and isolation](#components) · [3 Single queue](#queue) · [4 Issue pipelines](#pipelines) · [5 Data and recovery](#data) · [6 Deployment and governance](#operations)

This reference follows the order filter bug from the [README](../README.en.md) so maintainers can trace who takes responsibility at each step, what lets work proceed, and where to verify delivery. The baseline is commit `273ad02` on `main`. The [package version](../package.json) at that commit is `0.9.0`. See the README for installation. Unimplemented designs are outside the scope of this reference.

<a id="context"></a>

## 1 System boundary and two delivery paths

Ticket `ORD-1` reports that the order list omits orders placed on the end date. The user wants a single-day filter to return every order from that day and exclude orders from the next day. They also request a regression test. Software Factory runs as a Node.js CLI in the project. It records these conditions in a specification and passes it to the implementer. Once implementation is complete, the factory runs the project's checks on the candidate commit. Only after the checks pass does an independent reviewer examine the changes. Maintainers can trace a candidate commit to its check records to see which version was tested.

```mermaid
flowchart LR
    U["User"] -->|Request| F["Software Factory"]
    O["Operator"] -->|Decisions| F
    F -->|Role tasks| R["Codex / Orca / DSH"]
    R -->|Changes and reports| F
    F <-->|Worktrees and commits| G["Git"]
    F <-->|Issues and PRs or MRs| P["GitHub / GitLab"]
    O -->|Issue readiness| P
```

The runner executes role assignments. The factory controls progress using check results, project policy, and any required human decisions. Git stores code revisions and the base branch that receives changes. When a project uses a remote platform, the factory also checks its Issues or merge records. **To identify the delivery path, first check whether the project configures `pipelines`.** Both paths can create Issues.

| When to use it | Who takes over after specification | How to verify delivery |
| --- | --- | --- |
| Keep work in one queue by omitting `pipelines` | The [engine](../src/engine.mjs) continues development on the same ticket | By default, the engine fast-forwards the local base after integration checks pass. Delivery through a GitHub pull request (PR) also requires verification of the remote merge, tested content, and local base. The ticket reaches `merged` on success |
| Let an operator decide when development can start by configuring `pipelines` | The planning ticket stops at `planned` after publishing the Issue. The [scheduler](../src/pipelines.mjs) assigns work from Issues an operator has marked ready | The scheduler verifies the merge of the GitHub PR or GitLab merge request (MR), confirms the local base contains the merge commit, checks applicable acceptance evidence, and syncs the Issue. The job then reaches `done` |

The README example uses the default single queue for new projects. The [Issue provider](../src/issues.mjs) setting `issues.provider` defaults to `gh`. Only the single queue allows `none` to skip remote Issue registration. Issue pipelines require `issues.provider` and `pipelines.provider` to match. Both must be `gh` or both must be `glab`, and `delivery.mode` must be `pull-request`.

[This repository](../.factory/config.json) uses GitHub Issue pipelines and merges changes into `main` through PRs from separate branches. Here, if `ORD-1` shows `planned`, follow the Issue to the scheduler job and PR to determine whether the fix has shipped.

<a id="components"></a>

## 2 Component responsibilities and execution isolation

All three platforms share the [`factory` CLI entry point](../bin/factory.mjs). Maintainers can trace an assignment in two directions. The team definition and current phase determine the instructions a role receives. The engine or scheduler decides whether work can proceed after the role responds.

| Step | Responsibility in the source | What to verify |
| --- | --- | --- |
| Build and installation | The [builder](../src/build.mjs) generates platform plugins, skills, and `workflow.json` from the [team definition](../teams/standard.json) and [workflow contract](../src/contract.mjs). The CLI installation command starts the build in a temporary directory. The [installer](../src/install.mjs) runs preflight checks and writes project files according to the [platform adapter](../src/adapters/targets.mjs) | Inspect the installed bundle in `.factory/tools/<platform>/` for stages and role mappings. The plugins use the shared CLI |
| Execution and scheduling | The CLI reads project configuration. The [engine](../src/engine.mjs) allocates worktrees, creates candidate commits, and runs checks. The [Issue scheduler](../src/pipelines.mjs) also assigns development jobs and collects their results | The ticket records the execution stage. The scheduler job records the current assignment |
| Role invocation | The [invoker](../src/invoke.mjs) normally uses the role setting in `runners`, then falls back to `runner`, which defaults to `codex`. Codex and DSH start a new process for each call and receive the assignment over standard input. Orca reuses a fixed group session | The engine records replies as evidence. Roles cannot change ticket state or approve on an operator's behalf |

Issue development and coordinator verification of remote candidates both use the assigned team’s runner. For each run, the scheduler sets `runner` to the team’s `agent` and clears `runners` so all roles use the same runner.

### Isolation and worktrees

The `repair` role can handle both specification revisions and code repairs for `ORD-1`. All specification phases use `read-only` access and return revisions as JSON. During coding, only `build` and `repair` receive `workspace-write` access, limited to the necessary files in the assigned worktree. The engine checks protected paths and commits the changes. Each round gets a fresh inspection worktree at the candidate commit. Once checks pass, read-only review takes place there. For single-queue integration, a separate worktree tests the candidate combined with the latest base.

The [worktree adapter](../src/adapters/workspace.mjs) defaults to Orca when the effective `runner` for that run is `orca` and to Git otherwise. Projects can set `workspaceProvider` independently. The factory verifies the repository, branch, and commit and [rejects reuse of the build worktree for inspection](../test/workspace-engine.test.mjs). It retains the worktree if its identity has changed or it contains uncommitted changes at release time.

Worktrees isolate working files. Processes under the same OS account still share host permissions. Project checks can execute candidate code before human approval, so both local and remote workers require trusted environments and code. A custom `command` runner must enforce its own sandbox permissions.

<a id="orca-run"></a>

### Native Orca groups and automation records

The [Orca dispatcher](../src/orca.mjs) verifies a dedicated bot and fixed group seat for each role. It uses native automation to send a summary, a reference to a temporary assignment file, and a unique marker. The factory accepts only the final reply from the member session associated with that dispatch. The factory stops waiting if receipt identifiers conflict or the seat changes.

To investigate scheduling problems, start with native automation records and group messages, then use the dispatch marker to match them to factory receipts. For ordinary tickets, the factory writes `room.jsonl` in the current attempt directory. When verifying a remote candidate, the coordinator writes the file under `remote-checks/<id>/<UUID>/` in the state directory. [PR repair](../src/repair.mjs) does not pass `recordDispatch`, so it produces no such receipt file. Confirm that the previous schedule has stopped before dispatching again.

<a id="queue"></a>

## 3 How a ticket moves through the single queue

The single queue uses `state` for the ticket's lifecycle status and `stage` for its most recent stage event. While `ORD-1` is `running`, its stage might be implementation (`build`), candidate checks (`check`), or integration testing (`integration-check`). To see which tickets are waiting for it, look at their `dependsOn` lists. The [engine](../src/engine.mjs) schedules a dependent ticket only when every listed prerequisite has reached `merged`.

The diagram shows selected transitions on the way to delivery. A ticket enters `running` during both development and integration.

```mermaid
flowchart TD
    Q["queued"] --> D["running"]
    D -->|Approval required| H["needs-human"]
    H -->|Approved| M["merge-queued"]
    D -->|No approval required| M
    M -->|Integration| I["running"]
    I -->|Local| F["merged"]
    I -->|GitHub PR| P["pr-ready"]
    P --> O["pr-open"]
    O -->|Verified sync| F
```

### From specification to merge queue

| Step | What lets work proceed | What happens if a condition is unmet |
| --- | --- | --- |
| Specification and clarification | The [planner](../src/planning.mjs) saves the draft and adds technical tasks after clarification. The engine validates the specification structure and independent review evidence, then registers an Issue if configured | If the time zone for grouping orders by day needs clarification, the ticket waits at `needs-clarification`. Answering all questions in the round returns it to `queued`. The next scan uses the saved draft and answers. For structural errors, `spec-fix` can revise the specification up to `maxSpecRepairs` times (default 2). The ticket moves to `held` if errors persist after the last revision or independent review evidence is invalid |
| Candidate and repair | After the candidate passes project checks and any applicable per-criterion commands, it goes to independent review. The single queue records the review as evidence. The reviewer's verdict has no authority to admit the candidate | If checks fail, the repair role uses the failure records to update the code. The engine checks the new commit. If checks still fail after all repairs, the ticket becomes `held` |
| Merge policy | Candidates that require no human confirmation or have received approval enter `merge-queued` | A ticket waiting at `needs-human` occupies no worker slot. Rejection by an authorized operator moves it to `rejected` |

The default [merge policy](../src/merge-policy.mjs) requires human confirmation when a change touches a designated path or exceeds the line limit. Manual mode requires confirmation for every ticket. Even in automatic mode, an unknown line count or an explicit `--require-human` flag requires human confirmation. The example uses the flag for `ORD-1`. Approval applies only to the exact candidate commit in this attempt. At approval and integration, the engine verifies the specification, candidate, policy settings, and digests of check and review records to prevent reuse of stale evidence after a branch moves.

### Why test again

Independent tickets can proceed in parallel up to the `concurrency` limit. Suppose another ticket lands a date conversion function first. The earlier order filter tests never exercised this combination. The engine integrates one ticket at a time in merge queue admission order. It merges the candidate into a separate worktree at the latest base, reassesses risk, and runs checks again. A merge conflict, a new reason for human review, or a failed integration check moves the ticket to `held` and leaves the base unchanged.

Local delivery fast-forwards the base to the tested integration commit. For [GitHub PR delivery](../src/pull-request.mjs), the engine pins the candidate and integration commits separately and moves the ticket to `pr-ready`. If the local base has advanced when the PR is about to open, the ticket goes back into the integration queue. Creating or reusing a PR moves it to `pr-open`.

Because `ORD-1` specifies `--require-human`, human approval lets the factory create a PR once integration passes. The factory will never automatically merge that PR, even with `delivery.autoMerge` enabled. For other PRs eligible for automatic merging, the ticket stays at `pr-open` even after GitHub merges the PR. Sync records `merged` only after confirming that the local base contains the remote merge commit and that its file tree matches the tested integration tree. Syncing a [PR closed without merging](../test/merge-engine.test.mjs) moves the ticket to `rejected` and keeps dependent tickets waiting.

<a id="pipelines"></a>

## 4 Issue pipelines and remote delivery

<a id="setup"></a>

### Handoffs across three pipelines

Suppose planning publishes `ORD-1` as a GitHub Issue under [this repository's configuration](../.factory/config.json). The planning ticket stops at `planned`. Development assigns a job based on the Issue and creates a separate development ticket. Delivery tracks the PR and updates the scheduler job after the merge. **Check the Issue for requirements, the scheduler job for the assignment, and the PR and base branch for the code that landed.**

```mermaid
sequenceDiagram
    participant P as Planning
    participant H as Operator
    participant R as GitHub / GitLab
    participant S as Scheduler
    participant W as Worker
    participant D as Delivery
    P->>R: Publish Issue
    H->>R: Mark Issue ready
    S->>R: Verify Issue and grant
    S->>W: Lease Issue at base
    W-->>S: Candidate and evidence
    S->>R: Publish PR or MR and label
    D->>D: Verify each criterion on the integration tree
    D->>R: Check remaining gates and request merge
    R-->>D: Confirm merge commit
    D->>D: Verify local base and evidence for the merged tree
    D->>R: Sync Issue
    D-->>S: Mark job done
```

The diagram shows a successful factory-initiated merge with this repository's per-criterion acceptance checks enabled. The top-level `delivery.autoMerge` setting controls delivery scans. This repository sets it to `true`. With scans disabled, development can still push branches, create PRs, and apply labels. When enabled, scans can submit merges and reconcile manual merges of tracked PRs.

<a id="ready"></a>

### From manual readiness to a development lease

The [backlog](../src/backlog.mjs) also accepts hand-written Issues with a clear title, goal, scope, and acceptance criteria. In either case, an operator listed in `pipelines.operators` must add `factory:ready` after finalizing the Issue. The factory checks label events and content edit times. The title, body, and routing labels determine the `revision`. The event ID of the label addition determines the authorization `generation`. Changes to requirements or routing require a fresh readiness label so the previous grant cannot cover the new scope.

The development ticket always has `kind` set to `software`. It does not inherit the original ticket’s delivery kind, `--require-human`, or `dependsOn` through the Issue. The readiness label authorizes development. Delivery policy governs merging separately. The [scheduler](../src/scheduler.mjs) reads dependencies from the Issue body or routing labels and matches them to prerequisite jobs by Issue number within the same repository. Once all prerequisite jobs are `done`, it matches jobs to workers by priority, queue position, team capabilities, and capacity. Each claim gets an assignment number (`fence`) and a lease token. Workers use the token to renew leases and return results. Expired leases move jobs to `quarantined`. Attaching a PR, updating a candidate, and completing a job also require the current assignment number so stale results cannot overwrite a new assignment.

### From candidate to publication

The worker takes the scope from the Issue, breaks it into technical tasks, and proceeds through implementation, checks, and review. When the development ticket reaches `candidate`, the worker returns a single-commit patch and evidence digests. The [scheduler](../src/pipelines.mjs) verifies authorization, assignment, and base, [reconstructs the candidate from the patch](../src/candidate.mjs), and checks the commit, file tree, and protected paths. For remote workers, the scheduler also repeats checks and independent review on its own host.

The scheduler creates or reuses a PR and records the receipt. The [platform adapter](../src/adapters/backlog.mjs) confirms that the signed-in user is both an authorized operator and the PR author. It checks the repository, source and target branches, candidate commit, and non-draft status. The factory can add `factory:merge` automatically if it has never been applied. It can reuse a valid grant and stops if the grant was revoked or its origin is unclear. The factory then labels the Issue `factory:in-review`.

<a id="deliver"></a>

### Delivery gates and repairs

[Delivery scans](../src/delivery.mjs) also handle manually opened PRs with valid merge authorization. [Platform checks](../src/adapters/delivery.mjs) cover remote merge dependencies declared in the PR, branch protection, continuous integration (CI), and native approval. The factory also checks protected paths and change risk. This repository consults a decision service for routine low-risk changes. Reaching the threshold or losing access to the service requires human review. Advice cannot relax existing gates.

This repository enables `ownerSelfReview`. To use this self-review option on GitHub, the PR author must be an authorized operator who owns the personal repository or is an active admin of the organization that owns it. The factory accepts the author's self-review for its risk check only if their latest review targets the current PR head, has status `COMMENTED`, and contains exactly `factory:owner-approve <head>` (where `<head>` is the full commit hash). This review does not count toward GitHub's required native approvals.

Both [automatic repair](../src/repair.mjs) after CI failure and operator-initiated repair based on GitHub review feedback require a PR published and tracked by the factory with valid `factory:merge` and `factory:repair` grants. Repair based on review feedback also requires `reviewEvidence` to be enabled. Merge conflicts do not trigger automatic code changes. After a repair, the factory repeats checks and independent review and verifies authorization and remote revisions before pushing the new commit.

<a id="acceptance"></a>

### Per-criterion acceptance and release of dependencies

This repository enables `pipelines.delivery.reviewEvidence`. The engine calls for repair if a [structured review](../src/review-gate.mjs) omits criteria, has an invalid format, reports missing implementation, or identifies medium- or high-severity issues. Before requesting a merge for a tracked factory PR, the factory also [verifies each criterion against the integration tree](../src/pr-acceptance.mjs). For example, even after project checks pass, someone still needs to verify that the filter includes every order from the end date. Projects can define per-criterion commands by Issue and revision in `acceptanceChecks`. This repository's shared configuration specifies none, so authorized operators must test the criteria and confirm their observations in a local interactive terminal. If the platform requires a merge queue or train, evidence for a fixed base cannot cover the future combination. An operator must handle the queue and verify the actual merged tree.

After the remote merge, the factory checks the local base and the actual merged tree. The delivery scan’s `sync` field shows `awaiting-base` until the scheduler’s local base contains the merge commit. If the base includes the commit but the evidence does not cover the merged tree, the field shows `awaiting-acceptance`. In both cases the scheduler job remains at `candidate`. Once both checks pass and the Issue is synchronized, [the scheduler job reaches `done`](../test/pipelines.test.mjs) and dependent jobs can be claimed.

<a id="data"></a>

## 5 Data, evidence, and recovery

### Locate the project and connect its records

Two independent clones of a repository can each have an `ORD-1` ticket. The [storage module](../src/storage.mjs) assigns a UUID to each newly registered Git project and saves its identifier and storage root in `factory-storage.json` in the common Git directory. Linked worktrees share that pointer. Independent clones register separately. The project directory defaults to `~/.factory/projects/<UUID>/`.

Run `factory storage status` to locate the records. For a registered project, `dir` gives the actual directory. It is `null` for an unregistered project with no legacy queue. The legacy file backend stores its queue under `.factory/state/`. If the command lists legacy queues from linked worktrees, see `sources[].dir` for their locations. Only projects using the legacy file backend require [verification and migration](../src/storage-admin.mjs) to SQLite before enabling Issue scheduling.

| Object to trace | Where records live and how they connect |
| --- | --- |
| Tickets and attempts | [`state.db`](../src/adapters/sqlite.mjs) stores the current record by project-local ticket ID and appends stage events in sequence. The `attempt` identifies an execution attempt and the `round` identifies a check cycle within it |
| Scheduler jobs and PRs | [`control.db`](../src/scheduler.mjs) stores the current job by `issue.key`, which combines the provider, repository, and Issue number. The candidate receipt links the development ticket ID and commit. The scheduler records the PR number and current head separately and retains PR associations when a new grant replaces the job |
| Single-queue acceptance | Candidate check files (`*-check.json`) and integration test files (`*-integration-check.json`) use the `criteria` field to record the results of the per-criterion commands run in that round |
| Independent acceptance for tracked factory PRs in Issue pipelines | Records under [`acceptance/`](../src/acceptance.mjs) bind the Issue content, revision, grant generation, assignment number, PR, source branch, candidate commit, integration base, and check policy. The recorded file tree serves as the reference for the actual merge result |

Consider the single-queue example in Section 3. Suppose `ORD-1` fails its initial check on the first attempt. After one repair, the candidate passes checks and undergoes independent review. In `runs/ORD-1/1/` under the project directory, compare the commits and process results in `0-check.json` and `1-check.json`. The `policy.json` file links the candidate check and review digests. Human decisions go into `human.json` separately. In this example, the engine writes `1-integration-check.json` only after the operator approves the candidate, the ticket enters integration, and the integration checks finish.

In Issue pipelines, follow the planning ticket to the Issue, then the scheduler job to the development ticket and PR. The worker holds the development attempt files. The scheduler host holds the verification records for remote candidates. After a PR repair, the originally returned commit may predate the current PR head. Use the current head to check each command result or manual confirmation in the acceptance record.

<a id="recovery"></a>

### Transaction boundaries and recovery

Process locks keep multiple coordinators from advancing the same queue concurrently. SQLite saves a ticket and its accompanying database event in one transaction. The scheduler uses separate transactions for claims, renewals, and results. No transaction spans both databases, evidence files, Git, and the remote platform. After an interruption, one log entry only establishes that execution reached a particular step.

- **Interruption after a local fast-forward.** On restart, the single-queue [engine](../src/engine.mjs) inspects only tickets without the `external` marker that are still in the `running` state. It checks admission evidence, integration tests, parent commits, and base history. It records `merged` only if it can verify the fast-forward, otherwise it records `failed`. Regular tickets in `failed` or `held` can be retried. The next execution gets a new attempt number.
- **Uncertain remote merge response.** The [delivery module](../src/delivery.mjs) records intent before submitting the request. A timeout can occur after the platform accepts it. Subsequent scans first check the remote merge result or queue entry. An ambiguous outcome keeps the record in place to prevent duplicate submissions.
- **Expired development lease.** Before manual recovery, stop the scheduler and check the worker's worktree and the remote PR. Only `quarantined` or `candidate` jobs can be retried or cancelled using the current `fence`. A retry also requires valid authorization in the record and no attached PR. Cancelling a job leaves previous remote writes in place.

<a id="operations"></a>

## 6 Deployment, observability, and governance boundaries

<a id="workers"></a>

### One scheduler for local and distributed execution

Issue pipelines centralize assignment, candidate publication, and delivery verification on the scheduler host. Local and remote workers in the diagram can run separately or together. Planning runs independently and hands work off through remote Issues.

```mermaid
flowchart LR
    subgraph Host["Scheduler host"]
        S["Scheduler"] <--> C[("control.db")]
        S <-->|Lease and candidate| L["Local worker"]
        S --> V["Verification and delivery"]
    end
    W["Remote workers"] -->|Poll, renew, return| S
    S -->|Lease| W
    S <-->|Issues and publication| P["GitHub / GitLab"]
    V <-->|Checks and merge| P
```

[`factory start`](../src/pipeline-cli.mjs) enables local claims by default. Providing `--roster` opens the worker interface. Adding `--scheduler` disables local claims. The scheduler host still needs to run project checks and reviews. At startup, each host checks the current base branch, committed project configuration, and fetch and push addresses for `origin`. A worker's local base commit must match its assignment.

[Remote workers](../src/worker.mjs) initiate long polls. HTTPS is required outside loopback. The scheduler uses its roster to verify the worker ID and unique authentication token on each request and to restrict available teams. Renewing a lease and returning results also require the lease token for that assignment.

The worker first checks that the assigned team name and `agent` match its local configuration. It then uses that team's `agent` as the runner and clears role overrides for this run. If a heartbeat fails, the worker requests cancellation of active work. After connectivity returns, use the scheduler's lease and candidate records to determine the outcome.

**Run one scheduler per backlog.** Process locks and control databases in independent clones cannot prevent another host from assigning the same work. Adding workers increases development concurrency. A scheduler outage still interrupts dispatch and lease renewal. Before switching hosts, stop the old instance, preserve scheduler records, and check [unfinished operations](#recovery).

<a id="monitoring"></a>

### Board, ticket records, and telemetry

[`factory web`](../src/web.mjs) aggregates projects registered under the local storage home by default. Use `--current` to select the current project. The service listens only on `127.0.0.1` and accepts only GET requests. The Web UI and CLI share an [in-process query service](../src/factory-service.mjs). The console reads ticket summaries, the detail page requests execution records on demand, and the monitor aggregates stage and group dispatch data. The CLI's `factory status` exposes more local ticket fields. The Web UI has no approval or retry controls.

The [ticket view](../src/ticket-view.mjs) groups tickets for the same Issue within a project and can move superseded records into history. When a matching scheduler job has a PR and reaches `done`, the view can mark the current development ticket as delivered. SQLite projects also support local annotations in `board-history.json` that match the ticket's state, attempt, and update time. **History classification leaves the ticket state intact.** The current implementation has no unified archive based on terminal ticket states. History can include records awaiting acceptance evidence.

[`factory metrics`](../src/metrics.mjs) compares duration, failures, and known usage across adjacent time windows. Optional [OTLP export](../src/telemetry.mjs) sends stage metrics, traces, and logs using an allowlist and is off by default. The [Prometheus query](../src/prometheus.mjs) aggregates stage executions over the last 48 hours across a shared backend, with no breakdown by project. Telemetry supports troubleshooting and carries no authority to prove delivery.

### How roles receive upstream references

`factory context` shows the project's configured [product and technical references](../src/knowledge.mjs) and any gaps. The single queue uses ticket content to retrieve relevant excerpts. Issue pipelines load only the entry indexes. Roles can use `factory knowledge read <index> <path>` to read a document from a specific library on demand. References help verify requirements and facts. They cannot change the task or grant permissions.

This repository sets `"knowledge": []`, so the absence of a library appears as a gap. If a project declares a required entry that cannot be read, `factory context` reports the gap and `factory run` stops before claiming tickets. If the same problem occurs while preparing a development role's assignment in an Issue pipeline, that invocation fails.

### Which changes can proceed to checks

The [engine](../src/engine.mjs) allows ordinary candidates to add or modify regular files only. It rejects deletions, type changes, symbolic links, and submodules. Ordinary candidates cannot touch the built-in exclusions `.factory` and `.gitmodules` or the project's `protectedPaths`. A match in `merge.humanPaths` triggers human confirmation under risk-based policy. Human confirmation cannot override path protection.

The single queue first runs [static checks](../src/productivity.mjs) by delivery kind. The `skill` check looks for a skill file, `mcp` for a server implementation and tests, and `readme` for a README. The default `software` kind skips this step. The engine then runs applicable document pairing and governance checks. If any of these checks fail, the engine marks the round as failed and skips the project check command.

On GitHub, a [maintenance proposal](../src/adapters/maintenance.mjs) allows a limited exception for protected files. The `maintenanceProposal` setting binds a specific factory PR, Issue, original commit, and individually authorized files. Repair must resume from a verified checkpoint. At delivery, the factory checks the new commit and grants against the [repair journal](../src/repair.mjs) and verifies the designated owner's confirmation of the current head under the [self-review rules](#deliver). GitHub's native approval requirements still apply.

### Scope of changes and supporting tests

For runner changes, [invocation arguments](../src/adapters/runners.mjs) affect running processes and [platform files](../src/adapters/targets.mjs) affect installed artifacts. Check the [role invocation tests](../test/invoke.test.mjs) and [installation tests](../test/install.test.mjs) respectively. Changes to board classification belong with the [view tests](../test/web.test.mjs). Changing when dependencies are released also requires examining the distinct conditions in the [single queue](../test/engine.test.mjs) and [scheduler](../test/scheduler.test.mjs).

To trace `ORD-1`, select the project and search the board's current and history lists. For a single queue, check whether the ticket reached `merged`. For Issue pipelines, use the Issue number to find the job in `factory pipeline status`. Even after the PR merges, a job still at `candidate` calls for checking the base, acceptance evidence, and Issue synchronization. Delivery is complete when the job reaches `done`.
