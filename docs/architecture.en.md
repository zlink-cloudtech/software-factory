# Software Factory architecture

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[Overview](#context) · [System architecture](#components) · [Key workflows](#flows) · [Data model](#data) · [Interface design](#interfaces) · [Risks and mitigations](#risks)

<a id="context"></a>

## Overview

Software Factory coordinates planning, development, independent review, and delivery in Git projects. Its design goals are to keep responsibilities consistent across runners, make each decision to proceed verifiable, and let maintainers trace merged code back to the original requirement. For example, ticket `ORD-1` in the [README](../README.en.md) requires the order filter to include the end date. A maintainer needs to know which commit passed the regression test and whether that change reached the base branch.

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

Users specify requirements and acceptance criteria. Authorized operators mark Issues ready for development or make human decisions required by policy. The factory uses a shared [Node.js CLI](../bin/factory.mjs) to assign work, run project checks, and store evidence. Runners execute role assignments and reviewers provide evidence for the factory to verify. Git manages worktrees, commits, and the base branch. When using GitHub or GitLab, the factory also checks authorization events or merge results on the platform. Project checks can execute candidate code before human approval, so use trusted environments and code.

Both paths can create Issues. They differ in who takes over after specification checks pass.

| Delivery path | Use case and constraints | Evidence of completion |
| --- | --- | --- |
| [Single queue](#queue) | New projects omit `pipelines` by default and keep work on one ticket. The [Issue provider](../src/issues.mjs) defaults to `gh`. Setting it to `none` skips remote registration | By default, the local base fast-forwards after integration checks pass. For GitHub pull request (PR) delivery, the local base must contain the remote merge commit, and the merged tree must match the tested integration tree. The ticket reaches `merged` on success |
| [Issue pipelines](#pipelines) | With `pipelines` enabled, the planning ticket stops at `planned` after publishing the Issue. An operator marks the Issue ready for development. Delivery uses the same platform via a GitHub PR or GitLab merge request (MR) | The scheduler verifies the remote merge, local base, and applicable acceptance evidence, then syncs the Issue. The job reaches `done` |

[This repository](../.factory/config.json) uses GitHub Issue pipelines and merges changes into `main` through PRs from separate branches. This reference covers the implementation at commit `273ad02` on `main` ([package version](../package.json) `0.9.0`). See [Quality and testing](quality-and-testing.en.md) for quality requirements and test coverage.

<a id="components"></a>

## System architecture

The factory separates workflow control from role execution. The ticket engine manages work within a ticket. The pipeline controller on the scheduler host coordinates Issue development, publication, and delivery. Both use shared facilities for invoking roles, running checks, and storing records. The diagram groups modules by responsibility. Arrows show the main calls and data access paths. Most modules run in the Node.js process that handles the command.

```mermaid
flowchart TD
    C["CLI and config"] --> B["Build and install"]
    C --> E["Ticket engine"]
    C --> P["Issue pipelines"]
    C --> Q["Queries and monitoring"]
    P -->|Development| E
    P --> D["Delivery and acceptance"]
    E --> S["Specification and planning"]
    E --> A["Roles and worktrees"]
    S -->|Role tasks| A
    A --> K["Knowledge"]
    D -->|Checks and repairs| A
    E --> T[("Project storage")]
    P --> T
    D --> T
    Q -->|Read| T
```

### CLI and project configuration

All three platforms share the [`factory` CLI entry point](../bin/factory.mjs). Commands that require project configuration read the team, base branch, and policies from `.factory/config.json`, then apply permitted local overrides from `.factory/local.json` by top-level field. Local settings cannot enable pipelines, turn on automatic merging if the project has disabled it, remove a project's PR requirement, or change its PR target branch. Projects with pipelines enabled also prohibit local overrides of checks and delivery gates. The [pipeline entry point](../src/pipeline-cli.mjs) also checks the base branch, committed project configuration, and remote repository before starting the scheduler.

### Team build and installation

The [team definition](../teams/standard.json) describes each role's responsibilities. The [workflow contract](../src/contract.mjs) defines stages, role permissions, and handoff requirements. The [builder](../src/build.mjs) uses both to generate platform plugins, skills, and `workflow.json`. The CLI installation command starts a build in a temporary directory. The [installer](../src/install.mjs) runs preflight checks and writes project files according to the [platform adapter](../src/adapters/targets.mjs), storing the bundle under `.factory/tools/<platform>/`. At runtime, plugins invoke the shared CLI, which loads team definitions from its own `teams/` directory. The bundled workflow file shows the role mappings at installation time.

### Specifications and knowledge

The [planning module](../src/planning.mjs) maintains the draft and clarification results. The technical planner adds tasks to the existing requirements. The [specification validator](../src/spec-schema.mjs) checks fields, mappings between tasks and acceptance criteria, and independent review evidence. The project's delivery path determines when development can start.

The [knowledge module](../src/knowledge.mjs) supplies product and technical material to roles. The single queue retrieves relevant excerpts based on ticket content. Issue pipelines provide entry indexes first and let roles read details on demand with `factory knowledge read <index> <path>`. These materials help verify requirements and facts and cannot grant write or approval privileges.

### Ticket engine

The [engine](../src/engine.mjs) records the base commit, allocates worktrees, and invokes roles by stage. Implementation and repair roles return file changes. The engine checks the actual diff, creates commits, runs project checks, and collects review evidence. In the single queue, it also applies [merge policy](../src/merge-policy.mjs) to determine whether human confirmation is required and schedules serial integration. Issue development uses the same engine to produce candidates. The pipeline controller handles publication.

#### Isolation and worktrees

The [worktree adapter](../src/adapters/workspace.mjs) defaults to Orca when the effective `runner` is `orca` and to Git otherwise. Projects can set `workspaceProvider` independently. The engine keeps the implementation worktree and creates a fresh worktree at each round's candidate commit for checks and read-only review. Single-queue integration uses another worktree to test the candidate combined with the latest base. Worktrees isolate working files. Processes under the same OS account still share host permissions.

### Role execution and platform adapters

The [invoker](../src/invoke.mjs) combines team instructions, stage permissions, and ticket context into an assignment. All specification phases are read-only. During coding, only implementation and repair roles may write to their assigned worktree. The invoker normally prefers the role setting in `runners`, then falls back to `runner`, which defaults to `codex`. The [process adapter](../src/adapters/runners.mjs) prepares arguments for Codex and DSH. The invoker starts a new process for each call.

<a id="orca-run"></a>

#### Native Orca groups and automation records

The [Orca dispatcher](../src/orca.mjs) reuses a fixed group session for each role's dedicated bot. The [sender](../src/adapters/orca-room-post.mjs) dispatches assignments through native automation. The [receiver](../src/adapters/orca-room-store.mjs) matches replies to the dispatch marker, automation records, and group seat. The factory accepts only the final result from the member session associated with that dispatch. For scheduling problems, see [how to check Orca receipts](#orca-recovery).

<a id="operations"></a>
<a id="workers"></a>

### Issue scheduling and workers

The [pipeline controller](../src/pipelines.mjs) reads ready Issues from the [backlog](../src/backlog.mjs). The [scheduler](../src/scheduler.mjs) maintains jobs and leases and assigns work by dependency, priority, and team availability. The diagram shows deployment boundaries. A local worker claims jobs within the scheduler process. [Remote workers](../src/worker.mjs) run as separate processes that initiate connections to the scheduler. Both can operate together, with one scheduler per backlog.

```mermaid
flowchart LR
    subgraph Host["Scheduler host"]
        S["Pipeline controller"] --> J["Scheduler"]
        J <--> C[("control.db")]
        J <-->|Lease and candidate| L["Local worker"]
        S --> V["Verification and delivery"]
    end
    W["Remote workers"] -->|Poll, renew, return| J
    J -->|Lease| W
    S <-->|Issues and publication| P["GitHub / GitLab"]
    V <-->|Checks and merge| P
```

Both Issue development and verification of remote candidates on the scheduler host use the assigned team's `agent` as the runner and clear per-role overrides for that invocation. Even a scheduler host that claims no local jobs must be able to run project checks and independent reviews.

### Delivery and acceptance

When the single queue uses PR delivery, the engine calls the [GitHub PR adapter](../src/pull-request.mjs) and, where applicable, the [automatic merge module](../src/auto-merge.mjs). This path skips the Issue pipeline delivery scan.

In Issue pipelines, the [delivery module](../src/delivery.mjs) uses [remote adapters](../src/adapters/delivery.mjs) to verify platform authorization, checks, and approvals. It combines these results with project risk policy to decide whether to request a merge. When per-criterion acceptance is enabled, the [acceptance module](../src/pr-acceptance.mjs) reconstructs the integration tree for each PR linked to a job and records project checks, per-criterion command results, and manual verification. The pipeline controller verifies the remote merge result, local base, and applicable acceptance evidence, then syncs the Issue before marking the corresponding job complete.

### Storage and queries

The [storage module](../src/storage.mjs) locates the project directory. The ticket engine maintains ticket records and the scheduler manages job assignments. The CLI and [Web service](../src/web.mjs) share an [in-process query service](../src/factory-service.mjs). The [ticket view](../src/ticket-view.mjs) joins local records into summaries and details for the console. The Web service starts separately and provides read-only access.

<a id="monitoring"></a>

### Monitoring and telemetry

The [metrics module](../src/metrics.mjs) aggregates stage duration, failures, and known usage by time window. The monitor also summarizes group dispatch activity. The [telemetry module](../src/telemetry.mjs) can send stage metrics, traces, and logs to an external collector. It is off by default. Monitoring data supports troubleshooting and comparisons across runs and has no role in merge decisions.

<a id="flows"></a>

## Key workflows

Both paths start by drafting a specification and clarifying requirements for the order filter bug. In the README's single queue, the engine keeps the original ticket through integration. With `pipelines` enabled, planning hands off the validated specification by publishing it as an Issue. Development must wait for an authorized operator to mark the Issue ready.

<a id="queue"></a>

### Single queue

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

#### From specification to merge queue

| Step | What lets work proceed | What happens if a condition is unmet |
| --- | --- | --- |
| Specification and clarification | The [planner](../src/planning.mjs) saves the draft and adds technical tasks after clarification. The engine validates the specification structure and independent review evidence, then registers an Issue if configured | If the time zone for grouping orders by day needs clarification, the ticket waits at `needs-clarification`. Answering all questions in the round returns it to `queued`. The next scan uses the saved draft and answers. For structural errors, `spec-fix` can revise the specification up to `maxSpecRepairs` times (default 2). The ticket moves to `held` if errors persist after the last revision or independent review evidence is invalid |
| Candidate and repair | After the candidate passes project checks and any applicable per-criterion commands, it goes to independent review. The single queue records the review as evidence. The reviewer's verdict has no authority to admit the candidate | If checks fail, the repair role uses the failure records to update the code. The engine checks the new commit. If checks still fail after all repairs, the ticket becomes `held` |
| Merge policy | Candidates that require no human confirmation or have received approval enter `merge-queued` | A ticket waiting at `needs-human` occupies no worker slot. Rejection by an authorized operator moves it to `rejected` |

The default [merge policy](../src/merge-policy.mjs) requires human confirmation when a change touches a designated path or exceeds the line limit. Manual mode requires confirmation for every ticket. Even in automatic mode, an unknown line count or an explicit `--require-human` flag requires human confirmation. The example uses the flag for `ORD-1`. Approval applies only to the exact candidate commit in this attempt. At approval and integration, the engine verifies the specification, candidate, policy settings, and digests of check and review records to prevent reuse of stale evidence after a branch moves.

#### Serial integration and delivery

Independent tickets can proceed in parallel up to the `concurrency` limit. Suppose another ticket lands a date conversion function first. The earlier order filter tests never exercised this combination. The engine integrates one ticket at a time in merge queue admission order. It merges the candidate into a separate worktree at the latest base, reassesses risk, and runs checks again. A merge conflict, a new reason for human review, or a failed integration check moves the ticket to `held` and leaves the base unchanged.

Local delivery fast-forwards the base to the tested integration commit. For [GitHub PR delivery](../src/pull-request.mjs), the engine pins the candidate and integration commits separately and moves the ticket to `pr-ready`. If the local base has advanced when the PR is about to open, the ticket goes back into the integration queue. Creating or reusing a PR moves it to `pr-open`.

Suppose the project is configured for PR delivery. The example ticket `ORD-1` specifies `--require-human`, so it needs approval to enter the integration queue. Once integration passes, an operator runs `factory pr open ORD-1` to create or reuse a PR. The factory will never automatically merge that PR, even with `delivery.autoMerge` enabled. For other PRs eligible for automatic merging, the ticket stays at `pr-open` even after GitHub merges the PR. Sync records `merged` only after confirming that the local base contains the remote merge commit and that its file tree matches the tested integration tree. Syncing a [PR closed without merging](../test/merge-engine.test.mjs) moves the ticket to `rejected` and keeps dependent tickets waiting.

<a id="pipelines"></a>

### Issue pipelines

<a id="setup"></a>

#### Handoffs across three pipelines

Suppose planning publishes `ORD-1` as a GitHub Issue under [this repository's configuration](../.factory/config.json). The planning ticket stops at `planned`. Development assigns a job based on the Issue and creates a separate development ticket. Delivery tracks the PR and updates the scheduler job after the merge. **Check the Issue for requirements, the scheduler job for the assignment, and the PR and base branch for the code that landed.**

```mermaid
sequenceDiagram
    participant P as Planning
    participant H as Operator
    participant R as GitHub / GitLab
    participant S as Scheduler host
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

#### From manual readiness to a development lease

The [backlog](../src/backlog.mjs) also accepts hand-written Issues with a clear title, goal, scope, and acceptance criteria. In either case, an operator listed in `pipelines.operators` must add `factory:ready` after finalizing the Issue. The factory checks label events and content edit times. The title, body, and routing labels determine the `revision`. The event ID of the label addition determines the authorization `generation`. Changes to requirements or routing require a fresh readiness label so the previous grant cannot cover the new scope.

The development ticket always has `kind` set to `software`. It does not inherit the original ticket’s delivery kind, `--require-human`, or `dependsOn` through the Issue. The readiness label authorizes development. Delivery policy governs merging separately. The backlog reads dependencies from the Issue body or routing labels. The [scheduler](../src/scheduler.mjs) matches them to prerequisite jobs by Issue number within the same repository. Once all prerequisite jobs are `done`, it matches jobs to workers by priority, queue position, team capabilities, and capacity. Each claim gets an assignment number (`fence`) and a lease token. Workers use the token to renew leases and return results. Expired leases move jobs to `quarantined`. Attaching a PR, updating a candidate, and completing a job also require the current assignment number so stale results cannot overwrite a new assignment.

#### From candidate to publication

The worker takes the scope from the Issue, breaks it into technical tasks, and proceeds through implementation, checks, and review. When the development ticket reaches `candidate`, the worker returns a single-commit patch and evidence digests. The [pipeline controller](../src/pipelines.mjs) verifies authorization, assignment, and base, [reconstructs the candidate from the patch](../src/candidate.mjs), and checks the commit, file tree, and protected paths. For candidates from remote workers, the pipeline controller also calls the engine on the scheduler host to repeat checks and independent review. If verification fails, the job moves to `quarantined`.

The pipeline controller creates or reuses a PR and asks the scheduler to record the receipt. The [platform adapter](../src/adapters/backlog.mjs) confirms that the signed-in user is both an authorized operator and the PR author. It checks the repository, source and target branches, candidate commit, and non-draft status. The factory can add `factory:merge` automatically if it has never been applied. It can reuse a valid grant and stops if the grant was revoked or its origin is unclear. The factory then labels the Issue `factory:in-review`.

<a id="deliver"></a>

#### Delivery gates and repairs

[Delivery scans](../src/delivery.mjs) also handle manually opened PRs with valid merge authorization. [Platform checks](../src/adapters/delivery.mjs) cover remote merge dependencies declared in the PR, branch protection, continuous integration (CI), and native approval. The factory also checks protected paths and change risk. This repository consults a decision service for routine low-risk changes. Reaching the threshold or losing access to the service requires human review. Advice cannot relax existing gates.

This repository enables `ownerSelfReview`. To use this self-review option on GitHub, the PR author must be an authorized operator who owns the personal repository or is an active admin of the organization that owns it. The factory accepts the author's self-review for its risk check only if their latest review targets the current PR head, has status `COMMENTED`, and contains exactly `factory:owner-approve <head>` (where `<head>` is the full commit hash). This review does not count toward GitHub's required native approvals.

Both [automatic repair](../src/repair.mjs) after CI failure and operator-initiated repair based on GitHub review feedback require a PR published and tracked by the factory with valid `factory:merge` and `factory:repair` grants. Repair based on review feedback also requires `reviewEvidence` to be enabled. Merge conflicts do not trigger automatic code changes. After a repair, the factory repeats checks and independent review and verifies authorization and remote revisions before pushing the new commit.

<a id="acceptance"></a>

#### Per-criterion acceptance and release of dependencies

This repository enables `pipelines.delivery.reviewEvidence`. During development, the engine schedules repairs up to the configured limit if a [structured review](../src/review-gate.mjs) omits criteria, has an invalid format, reports missing implementation, or identifies medium- or high-severity issues. Before requesting a merge for a tracked factory PR, the factory also [verifies each criterion against the integration tree](../src/pr-acceptance.mjs). For example, even after project checks pass, someone still needs to verify that the filter includes every order from the end date. Projects can define per-criterion commands by Issue and revision in `acceptanceChecks`. This repository's shared configuration specifies none, so authorized operators must test the criteria and confirm their observations in a local interactive terminal. If the platform requires a merge queue or train, evidence for a fixed base cannot cover the future combination. An operator must handle the queue and verify the actual merged tree.

After the remote merge, the factory checks the local base and the actual merged tree. The delivery scan’s `sync` field shows `awaiting-base` until the scheduler’s local base contains the merge commit. If the base includes the commit but the evidence does not cover the merged tree, the field shows `awaiting-acceptance`. In both cases the scheduler job remains at `candidate`. Once both checks pass and the Issue is synchronized, [the scheduler job reaches `done`](../test/pipelines.test.mjs) and dependent jobs can be claimed.

<a id="data"></a>

## Data model

### Project identity and storage

Two independent clones of a repository can each have an `ORD-1` ticket. The [storage module](../src/storage.mjs) assigns a UUID to each newly registered Git project and saves its identifier and storage root in `factory-storage.json` in the common Git directory. Linked worktrees share that pointer. Independent clones register separately. The project directory defaults to `~/.factory/projects/<UUID>/`.

Run `factory storage status` to locate the records. For a registered project, `dir` gives the actual directory. It is `null` for an unregistered project with no legacy queue. The legacy file backend stores its queue under `.factory/state/`. If the command lists legacy queues from linked worktrees, see `sources[].dir` for their locations. Only projects using the legacy file backend require [verification and migration](../src/storage-admin.mjs) to SQLite before enabling Issue scheduling.

### Tickets, events, and scheduler jobs

The [ticket database](../src/adapters/sqlite.mjs) (`state.db`) stores the current ticket and its history. The [scheduler database](../src/scheduler.mjs) (`control.db`) stores Issue assignments and candidate receipts. The table distinguishes SQL columns from fields inside JSON records. SQLite enforces the foreign key from events to tickets. Triggers keep `events` and `pr_history` append-only. The application checks links between scheduler records and across databases, files, and hosts.

| Entity | Identifier and location | Relationship |
| --- | --- | --- |
| Ticket | The primary key is `tickets.id`. The `record` JSON stores the current state. The `attempt` counter starts at 0 on initial enqueue and increments at the start of each new attempt. Both initial enqueue and retry omit `stage` | One ticket can have multiple attempts. The ticket ID and `attempt` identify an attempt, with no separate attempt table |
| Stage event | The primary key is `events.seq`. The foreign key `events.ticket_id` references `tickets.id` | The `attempt` column groups events by attempt. The event JSON can include a `round`. Planning rounds and code check rounds have separate numbering |
| Issue and job | The primary key `jobs.key` combines provider, repository, and Issue number. The `issue` JSON stores the snapshot, including `revision` and `generation` | The scheduler keeps one current job per key. The composite primary key `grants(key, generation)` records observed grant generations to prevent replay |
| Worker and lease | A claim writes `workerId`, `team`, `fence`, `token`, and `expiresAt` on the job | The worker ID corresponds to `workers.id`. The `assignments` table tracks the last assignment number for each worker and team. The job row holds the active lease |
| Candidate and PR | In the job's `result` JSON, `id` and `head` identify the development ticket and original commit. The current PR commit is `pr.head` | Attaching a PR or recording a repaired head appends to `pr_history`. The primary key is `(number, prefix, head)`, where `prefix` identifies the provider and repository. Each row retains the Issue key and assignment number |

In an Issue pipeline, planning ticket `ORD-1` can remain at `planned` and the development ticket at `candidate` even after the scheduler job’s `jobs.state` reaches `done`. The development ticket’s `external.key` matches `jobs.key`. For a verified candidate, `result.id` identifies the development ticket on the worker.

### Evidence for the tested commit

For a single queue, the `criteria` field in the candidate check and integration test files records the per-criterion commands' results. For tracked factory PRs in Issue pipelines, [independent acceptance records](../src/acceptance.mjs) live under `acceptance/`. Their identity binds the Issue content, revision, grant generation, assignment number, PR, source branch, candidate commit, integration base, and check policy. The recorded file tree serves as the reference for the actual merge result.

Consider the [single-queue example](#queue). Suppose `ORD-1` fails its initial check on the first attempt. After one repair, the candidate passes checks and undergoes independent review. In `runs/ORD-1/1/` under the project directory, compare the commits and process results in `0-check.json` and `1-check.json`. The `policy.json` file links the candidate check and review digests. Human decisions go into `human.json` separately. In this example, the engine writes `1-integration-check.json` only after the operator approves the candidate, the ticket enters integration, and the integration checks finish.

In Issue pipelines, follow the planning ticket to the Issue, then the scheduler job to the development ticket and PR. The worker holds the development attempt files. The scheduler host holds the verification records for remote candidates. After a PR repair, the originally returned commit may predate the current PR head. Use the current head to check each command result or manual confirmation in the acceptance record.

### Derived board views

The [ticket view](../src/ticket-view.mjs) groups tickets for the same Issue within a project and can move superseded records into history. When a matching scheduler job has a PR and reaches `done`, the view can mark the current development ticket as delivered. SQLite projects also support local annotations in `board-history.json` that match the ticket's state, attempt, and update time. **History classification leaves the ticket state intact.** The current implementation has no unified archive based on terminal ticket states. History can include records awaiting acceptance evidence.

<a id="interfaces"></a>

## Interface design

### Operators and the project CLI

The [CLI](../bin/factory.mjs) takes the requested action from command-line arguments and reads the base branch and check policy from project configuration as needed. For example, `factory add` accepts a ticket ID, title, and body, enqueues the ticket, and prints its JSON record. The `factory status` command returns an array of local tickets with the `planning` field omitted. To see pending questions, look up a ticket by ID with `factory spec show ORD-1`. See `factory help` for arguments and options.

The `issues.provider` setting defaults to `gh`. Only the single queue allows `none`. The default `delivery.mode` is `local`. The single queue also supports GitHub delivery in `pull-request` mode. Issue pipelines require `delivery.mode` to be `pull-request`. The effective values of `issues.provider` and `pipelines.provider` must both be `gh` or both be `glab`, and `pipelines.readiness` must be `manual`. Both fetch and push URLs for `origin` must point to the repository specified by `pipelines.repository`.

In the single queue, `factory run` processes eligible tickets and can integrate changes locally and update the base. With pipelines enabled, `factory planning run` reuses `run`. The planning ticket stops at `planned` after publishing the Issue. The scheduler host coordinates development. The project setting `check` is an array containing a command and its arguments, such as `["npm", "test"]`.

On normal completion, the CLI prints an array of summaries and sets the exit code from a snapshot of all local tickets, including those it did not process in this run. It sets exit code 1 if any tickets remain in `held`, `failed`, `needs-human`, or `needs-clarification`. A `rejected` ticket alone does not trigger that code. The CLI maps `UsageError` to exit code 2 and other unhandled exceptions to 1, with diagnostics on standard error.

### The engine, roles, and worktrees

[Role invocation](../src/invoke.mjs) and [worktree allocation](../src/adapters/workspace.mjs) are internal interfaces. The engine provides the ticket, role, round, working directory, and evidence for the current stage. Process-based runners read prompts from standard input. A [result parser](../src/adapters/usage.mjs) extracts final text and available usage data from native Codex and DSH events. Orca retrieves text from the assigned group session. Empty replies, process timeouts, and unsuccessful exits fail the invocation.

All specification phases use `read-only` access, including the `repair` role during `spec-fix`. During coding, only `build` and `repair` receive `workspace-write` access. All other roles remain read-only.

The engine calls `acquire` with a purpose, target commit, ticket ID, attempt number, and output directory. It receives a handle with the absolute path `cwd` and branch `branch`. Before assigning the worktree to a role, the engine checks the repository, commit, worktree identity, and clean status. It passes the handle back to `release` for disposal. If a dedicated PR reference preserves an unmerged candidate, the adapter also verifies which commit the reference points to.

### Browser and local read-only service

By default, [`factory web`](../src/web.mjs) aggregates locally registered projects at `127.0.0.1:4317`. The following GET endpoints return JSON on success and plain text on error. In aggregate mode, use `project` to select a short project identifier returned by the service. Omit this parameter with `--current`.

| Path | Parameters and results |
| --- | --- |
| `/api/console`, `/api/board` | The former returns ticket summaries and statistics. The latter also includes detailed events, metrics, and group dispatch records |
| `/api/ticket` | The `id` selects a single ticket. Aggregate mode also requires a project |
| `/api/monitor` | The `hours` parameter accepts 24, 48, 168, or 720 and defaults to 48. Returns aggregate statistics without a ticket list |
| `/api/dispatches` | The `page` parameter starts at 1. Each page contains up to 20 group dispatch records |
| `/api/telemetry` | Returns `samples` on success, 404 if Prometheus queries are disabled or the request includes parameters, and 503 if an enabled query fails |

Failed host or origin checks return 403. Methods other than GET return 405. Unknown paths, projects, or tickets and unsupported `hours` values return 404. Query exceptions return 503. The Web service exposes filtered views and has no download route for raw execution evidence.

### Remote workers and the scheduler

Providing `--roster` to [`factory start`](../src/pipeline-cli.mjs) enables the [worker interface](../src/worker.mjs) on `127.0.0.1:4319` by default. Adding `--scheduler` disables local claims. HTTPS is required outside loopback. Workers send POST requests with their identity in `x-factory-worker` and the corresponding roster credential in `Authorization: Bearer <token>`. The `token` in the JSON request body is the lease token for the current assignment.

| Path | Request body | Successful result and side effects |
| --- | --- | --- |
| `/claim` | `{}` | Long-polls for work and returns a lease containing the Issue, team, and token, or `null` if no job matches |
| `/heartbeat` | `token` | Renews the lease and returns the new `expiresAt` |
| `/complete` | `token`, `result` | Registers the candidate and returns the job's `key` and `state`. The scheduler host must still verify it before publication. Candidate JSON must be smaller than 1 MiB and cannot include a PR receipt |
| `/quarantine` | `token` | Quarantines a job with an uncertain outcome and returns `null` |

Authentication failures return 401. After authentication, unknown methods or paths return 404. A missing or non-string lease token where required returns 400, as does a candidate result containing the current authentication or lease token. Body parsing errors, other candidate validation exceptions, and stale leases return 409.

### Code hosting platforms and observability endpoints

The [GitHub](../src/pull-request.mjs) and [GitLab](../src/adapters/gitlab-pr.mjs) adapters take the candidate commit and base information, push a branch, and create or reuse a request. Both return `number` and `url`. The [delivery adapter](../src/adapters/delivery.mjs) queries the platform through `gh` or `glab` to verify identity, authorization, and check results. Incomplete evidence blocks merging. Uncertain remote writes require [reconciliation](#recovery).

Setting `OTEL_EXPORTER_OTLP_ENDPOINT` enables telemetry export over [OTLP/HTTP](../src/telemetry.mjs). Setting `OTEL_SDK_DISABLED=true` disables export. Setting `FACTORY_PROMETHEUS_URL` for the Web service enables a [fixed query](../src/prometheus.mjs) that aggregates stage executions over the past 48 hours across a shared backend, with no breakdown by project. The backend must convert delta values to cumulative values. Both endpoints require valid URLs without credentials, query parameters, or fragments. HTTPS is required outside loopback.

<a id="risks"></a>

## Risks and mitigations

### Execution and input trust

| Risk | Existing safeguards | Remaining limits and response |
| --- | --- | --- |
| Candidate code runs before approval | The [engine](../src/engine.mjs) uses a separate worktree to check the candidate and limits the environment variables passed to project checks | Worktree isolation does not restrict host permissions. Use trusted code and hosts for workers and scheduler verification. Custom `command` runners must enforce their own sandbox |
| Missing references or instructions embedded in external material | The [knowledge module](../src/knowledge.mjs) checks paths and reports gaps. The [invoker](../src/invoke.mjs) treats references and upstream results as untrusted input | This repository sets `"knowledge": []`. The gap appears in `factory context`. If a required entry is unreadable, `factory run` stops before claiming tickets. The same problem during Issue development fails the role invocation |
| Reuse of a workspace or unexpected edits | The engine [rejects reuse of the implementation worktree for inspection](../test/workspace-engine.test.mjs) and checks identity and cleanliness before release | If the worktree identity changes or uncommitted edits remain, the factory keeps the workspace. Check the commit, path, and release record in `workspaces.jsonl` before cleanup |
| Duplicate assignments across hosts | Workers check the assigned team, runner, and base commit. The [scheduler](../src/scheduler.mjs) checks lease ownership | Independent clones share no scheduler lock. Keep one scheduler per backlog. If a host switch is necessary, stop the old instance and preserve the control database and evidence files first |

### Protected paths and exceptions

The [engine](../src/engine.mjs) allows ordinary candidates to add or modify regular files only. It rejects deletions, type changes, symbolic links, and submodules. Ordinary candidates cannot touch the built-in exclusions `.factory` and `.gitmodules` or the project's `protectedPaths`. A match in `merge.humanPaths` triggers human confirmation under risk-based policy. Human confirmation cannot override path protection.

The single queue first runs [static checks](../src/productivity.mjs) by delivery kind. The `skill` check looks for a skill file, `mcp` for a server implementation and tests, and `readme` for a README. The default `software` kind skips this step. The engine then runs applicable document pairing and governance checks. If any of these checks fail, the engine marks the round as failed and skips the project check command.

On GitHub, a [maintenance proposal](../src/adapters/maintenance.mjs) allows a limited exception for protected files. The `maintenanceProposal` setting binds a specific factory PR, Issue, original commit, and individually authorized files. Repair must resume from a verified checkpoint. At delivery, the factory checks the new commit and grants against the [repair journal](../src/repair.mjs) and verifies the designated owner's confirmation of the current head under the [self-review rules](#deliver). GitHub's native approval requirements still apply.

<a id="recovery"></a>

### Transaction boundaries and recovery

Process locks keep multiple coordinators from advancing the same queue concurrently. SQLite saves a ticket and its accompanying database event in one transaction. The scheduler uses separate transactions for claims, renewals, and results. No transaction spans both databases, evidence files, Git, and the remote platform. After an interruption, one log entry only establishes that execution reached a particular step.

- **Interruption after a local fast-forward.** On restart, the single-queue [engine](../src/engine.mjs) inspects only tickets without the `external` marker that are still in the `running` state. It checks admission evidence, integration tests, parent commits, and base history. It records `merged` only if it can verify the fast-forward, otherwise it records `failed`. Regular tickets in `failed` or `held` can be retried. The next execution gets a new attempt number.
- **Uncertain remote merge response.** In Issue pipelines, the [delivery module](../src/delivery.mjs) records intent before submitting the request. A timeout can occur after the platform accepts it. Subsequent scans first check the remote merge result or queue entry. An ambiguous outcome keeps the record in place to prevent duplicate submissions.
- **Expired development lease.** Before manual recovery, stop the scheduler and check the worker's worktree and the remote PR. Only `quarantined` or `candidate` jobs can be retried or cancelled using the current `fence`. A retry also requires valid authorization in the record and no attached PR. Cancelling a job leaves previous remote writes in place.

### Scheduler outages and missing Orca replies

A scheduler outage interrupts new assignments and renewals. After a heartbeat failure, the [remote worker](../src/worker.mjs) requests cancellation of active work. A lost response may mean the scheduler already accepted a candidate. When connectivity returns, check the lease and candidate records before deciding whether to recover the job.

<a id="orca-recovery"></a>

The [Orca dispatcher](../src/orca.mjs) stops waiting if receipt identifiers conflict or the seat changes. To investigate scheduling problems, start with native automation records and group messages, then use the dispatch marker to match them to factory receipts. For ordinary tickets, the factory writes `room.jsonl` in the current attempt directory. When verifying a remote candidate, the scheduler host writes the file under `remote-checks/<id>/<UUID>/` in the state directory. [PR repair](../src/repair.mjs) does not pass `recordDispatch`, so it produces no such receipt file. Confirm that the previous schedule has stopped before dispatching again.

To trace `ORD-1`, select the project and search the board's current and history lists. For a single queue, check whether the ticket reached `merged`. For Issue pipelines, use the Issue number to find the job in `factory pipeline status`. Even after the PR merges, a job still at `candidate` calls for checking the base, acceptance evidence, and Issue synchronization. Delivery is complete when the job reaches `done`.

For the checks and tests that cover these safeguards, see [Quality and testing](quality-and-testing.en.md).
