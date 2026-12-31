# Software Factory target architecture

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[Overview](#context) · [Overall architecture](#components) · [Key flows](#flows) · [Data model](#data) · [Interface design](#interfaces) · [Risks and mitigations](#risks)

**Diagram index** · [Editable draw.io source](architecture.drawio)

| Page | Title | Section |
| --- | --- | --- |
| 01 | [System boundary](images/01-System-boundary.png) | [Overview](#context) |
| 02 | [Domain architecture](images/02-Domain-architecture.png) | [Domain architecture view](#domain-view) |
| 03 | [Module dependencies](images/03-Module-dependencies.png) | [Technical architecture view](#technical-view) |
| 04 | [DSH Host binding assembly](images/04-DSH-Host-binding.png) | [DSH Host binding](#dsh-host-binding) |
| 05 | [Delivery sequence](images/05-Delivery-sequence.png) | [Key flows](#flows) |
| 06 | [Evidence model](images/06-Evidence-model.png) | [Data model](#data) |

<a id="context"></a>

## Overview

Factory defines a delivery workflow that can be reused across mainstream agent hosts. A developer submits a request in a host session. Factory turns the request into verifiable acceptance criteria and advances the work in stages.

**Delivery boundary**　A run starts with a clean worktree and leaves local changes for inspection. Factory can report `ready` only when the project check succeeds and an independent review provides supporting evidence for each criterion on the same candidate. The project maintainer decides whether to trust the project and its check scripts, prepares dependencies, reviews the local changes and decides whether to merge. The project’s delivery process owns commits, pushes, merges and releases.

### Glossary

| Term | Meaning in this document |
| --- | --- |
| Agent host | The agent runtime environment that hosts the Factory plugin, sessions and tool execution. The developer submits requests in a host session. The host selects models, manages the main session and role-specific child sessions, and provides tool permissions, sandboxing and user interaction. The host performs edits and checks in the designated worktree. Factory defines the stage order and acceptance criteria. The host carries out the work and enforces its permissions. |
| `Agents` | The host abstraction in Figures 01 and 03. It represents the host capabilities that Factory requires. An integrated host provides the main session and role-specific child sessions for a run. |
| Host binding | The host adapter that the Factory plugin creates for the current tool call. It connects session, permission, constrained execution and user interaction capabilities to the Run service. See [Host binding design](#host-binding). |

### System boundary

![System boundary](images/01-System-boundary.png)

**Figure 01 · System boundary**　Orange denotes Agent hosts, grey an in-process plugin, green Factory tools and storage, and white the caller and project resources. The hollow UML arrows point to `Agents`, the host abstraction. DSH's solid border marks the implemented Web binding. Dashed borders mark Codex and Claude Code as hosts with no binding yet. Green arrows show calls or writes. Black dashed arrows show the CLI installing the plugin or reading local records for maintenance. The grey dashed line shows that the current plugin runs in the DSH process.

| Node or boundary in the diagram | Responsibility |
| --- | --- |
| Codex | A host awaiting integration. Requires a Codex binding |
| DSH | The integrated host. Developers enter through the Factory preset in DSH Web |
| Claude Code | A host awaiting integration. Requires a Claude Code binding |
| Developer | Submits requests, answers clarifying questions, checks progress or stops a run in the host session |
| Agents | Selects models, receives messages, manages parent and child sessions, and provides file access, sandboxed execution, cancellation and user interaction |
| Git worktree | The local worktree where the host edits files and runs project checks. It holds candidate changes for checks and review |
| Factory CLI | Installs and removes the DSH Web plugin, diagnoses configuration and queries local run records in read-only mode |
| DSH · Cordis | The plugin-loading environment inside the DSH process where the Factory plugin runs |
| Factory plugin | Limits tools by role, applies workflow rules to determine the stage, verifies the candidate and acceptance evidence, and writes run records |
| Local SQLite | Stores run state, events and lock files by worktree under the current user's home directory |

The Factory plugin reads and writes SQLite in the agent host process. The Factory CLI queries it in read-only mode in its own process. No database service is required. See [Local persistence](#local-storage).

<a id="components"></a>

## Overall architecture

<a id="domain-view"></a>

### Domain architecture view

A run starts with a developer request. Factory turns it into a specification with acceptance criteria and implementation tasks. Implementation or repair produces a local candidate change. Project checks and independent review each provide acceptance evidence for the same candidate. The deliverable is the local change and its evidence for the project maintainer to inspect.

#### Roles

A role defines the work to perform in a stage, the worktree permissions it needs, and the result it hands off. The main session collects the request, asks Factory to advance the run, and reports the result. Factory assigns a role based on the current stage, and each role execution uses a separate child session. The four roles share a single Factory preset. At runtime, Factory reads each role’s task prompt and allowed tools from the [bundled role definitions](../teams/factory.json).

| Role | Worktree access | Output |
| --- | --- | --- |
| Planning `plan` | Read-only | Verifies project facts and defines the specification, acceptance criteria and corresponding implementation tasks. Submits a draft and a clarifying question when the developer must make a decision |
| Implementation `build` | Authorized writes | Changes the code and tests according to the specification to produce a candidate change |
| Review `review` | Read-only | Independently inspects the candidate diff and reports a verdict and evidence for each criterion, along with actionable findings |
| Repair `repair` | Authorized writes | Addresses a failed check or review finding to produce the next candidate for checks |

The host runs the project checks and supplies the actual check receipts. The developer answers clarification questions, and the project maintainer decides whether to merge the local changes.

#### Delivery flow

![Domain architecture](images/02-Domain-architecture.png)

**Figure 02 · Domain architecture**　Green activities are performed by roles, orange marks the project checks run by the host, white marks activities involving the developer, and grey marks workflow decisions or states. Solid arrows show the handoff order. Square brackets indicate branch conditions, and guillemets label what is handed off.

Implementation starts after the specification passes validation. When planning raises a decision, the developer answers before planning resumes. The candidate goes through project checks first and proceeds to independent review after the checks pass. Factory reports `ready` only when a successful check receipt and an independent review that confirms every acceptance criterion is met refer to the same candidate.

When a project check completes normally with a nonzero exit code or a completed independent review requests changes, Factory assigns repair while attempts remain. The repaired candidate goes through project checks again and proceeds to a new independent review after the checks pass. A run allows at most two repairs and enters `blocked` if another repair is needed after the allowance is exhausted. See [Key flows](#flows) for interruptions and manual recovery.

<a id="technical-view"></a>

### Technical architecture view

The Factory plugin and Host binding implement the domain roles through child sessions and tool permissions. Run service initiates each stage. Workflow rules determine whether to advance based on check receipts, review evidence and candidate identity. Git workspace verifies the candidate change, and Run store preserves run state and evidence. The selected host performs edits and project checks. The Factory plugin and Run service respond to tool calls from the main session inside that host process. Each call advances at most one stage.

![Module dependencies](images/03-Module-dependencies.png)

**Figure 03 · Module dependencies**　The agent host process is on the left, the Factory CLI process is on the right, and local configuration and resources are in the middle. Solid green arrows show runtime calls and data access, solid black arrows show CLI diagnostics and read-only queries, and dashed grey arrows show plugin registration, configuration, or interface realization. The hollow triangle points to the Host binding interface.

`Agents` passes the main-session tool call to the Factory plugin. The plugin creates a Host adapter that implements the Host binding interface for that call, then passes it to `runService({ workspace, store, sessionId, host })`. Run service uses `host` to call the five operations shown and applies Workflow rules to advance the stage. The host edits the Git worktree and runs project checks. Git workspace reads the worktree to verify its state. The Factory CLI manages plugin registration through the Host profile. Each process loads Git workspace and Run store separately and opens the same worktree’s Local SQLite files through Run store. The host side reads and writes, and the CLI side opens the files read-only.

#### Component design

<a id="host-binding"></a>

##### Host binding

Host binding adapts the Agent host to the Run service. Factory defines when to start role work or a project check and how to accept the result. Creating child sessions, limiting tool permissions, running sandboxed commands and asking the user questions require the current host's interfaces. Those interfaces and result formats can differ between hosts. The binding keeps these differences in the host integration so each host can use the same stage order and acceptance rules.

**Association and assembly**　The design uses assembly at the host entry point and call-scoped dependency injection. Every host that integrates with Factory must provide its own tool entry point and implement the same Host binding operations. When the main session calls a tool, the entry point builds the binding from the host-provided session identity, current tool call and verified worktree root. It passes the binding as `host` to `runService({ workspace, store, sessionId, host })`. The tool entry point selects the adapter implementation for its host. The Run service uses the binding object supplied by the entry point directly. The adapter lives for that tool call and is assembled again on the next call. Each host's own registration mechanism loads its plugins, presets and tool entry points. A role child session uses the permissions registered for that dispatch.

**Interface definition**　`host` is a JavaScript object of operations bound to the current call. `assertLocal` verifies synchronously. The remaining operations are asynchronous and accept a cancellation signal. The Run service calls the operation for the current stage and validates its result.

| Operation signature | Input constraints and result |
| --- | --- |
| `assertLocal()` | Verifies that the current session’s working directory and its `workspace-write` policy root match the bound local worktree, and that file and command executors advertise sandbox support. Throws `CAPABILITY_MISSING` if verification fails |
| `delegate({ run, childId, view, signal, stats })` | Dispatches the specified child for `run.stage`. The `view` governs worktree access and write verification. The `stats` object tracks denials. Returns `output` matching the role schema and `child` as a digest of `childId`. Planning and review use the path sets `readPaths` and `inspected` respectively. Planning may also return `planningSkill` |
| `check(command, signal)` | Runs the Factory-selected project check in the worktree sandbox. Verifies sandbox enforcement before execution. Returns the project check’s `exitCode`, `sandbox` and interruption fields `timedOut`, `aborted` and `signal`, with optional failure `hints`. A normal nonzero exit still produces a check receipt |
| `ask(question, signal)` | Shows the Factory-provided question and options in the original main session. Returns `answers` containing one response. The Run service checks the question ID and reads one choice from `selected`, or free text from `custom` if `selected` is empty |
| `confirm(action, runSummary, signal)` | Asks an operator through the current host to authorize one `resume` or `close` operation. The request is tied to the current call and the run ID and revision in the summary. Returns the host’s authorization result for the Run service to check for `allowed-once` |

Adapters use `outputs[stage]` in the [role output contract](../src/contract.mjs) to constrain `delegate` output. Factory validates `check` receipts using `validateCheck` in the [check rules](../src/core/rules.mjs).

Before dispatch, `delegate` registers permissions for the child session’s identity, role and worktree. The Run service sets an execution deadline for each role stage. The current limit is 10 minutes, including child session startup and waiting for the result. If the user cancels the current tool call or the role stage reaches that deadline, the `signal` passed to `delegate` tells the adapter to stop the task. The adapter gives the same signal to the host when starting the child session.

Once the host has returned an object that controls the child session, the adapter responds to a stop signal by asking the host to end the child session. It waits for the child session to report how it ended and for the cleanup attempt to finish. The adapter also cleans up after normal completion. Before it exits, the adapter removes the permissions registered for that dispatch, including when startup or cleanup fails.

For example, when implementation begins, the Run service records the stage start and calls `delegate`. The binding starts that stage's child session. Tool guards restrict write paths, and tool results record actual writes. The child submits a structured result. After host cleanup, the Run service verifies that the Git changes match the observed writes, and Workflow rules decide whether the run can advance to checks. If the host lacks a required capability or child cleanup fails, the binding returns an error and the Run service marks the stage as blocked.

##### Run service

The Run service (`src/core/run.mjs`) advances the workflow within a tool call. When advancing a run, it verifies session ownership and run revision under the Run store worktree lock. Before dispatching a role or check, it verifies the worktree and records the stage start. After receiving the result, it verifies the worktree again, passes the result to Workflow rules and saves the next state. Separate start and outcome commits let Factory identify an unfinished stage after a process exits.

##### Workflow rules

Workflow rules (`src/core/rules.mjs`) compute the next state from the saved plan, current candidate and validated results. They check acceptance coverage, project check results, review evidence and the repair limit. A run can enter `ready` only when a successful check and an independent review satisfying all acceptance criteria refer to the same candidate. Rules operate on supplied data. The respective modules handle host calls, Git reads and persistence.

##### Git workspace

Git workspace (`src/local/workspace.mjs`) inspects the baseline commit, branch, index and file changes in read-only mode. Its snapshots and fingerprints let the Run service detect workspace drift and verify candidate consistency. It also supplies controlled file lists and diffs to role sessions and worktree diagnostics to the CLI. The host edits files and runs project checks in the Git worktree.

##### Run store

Run store (`src/local/store.mjs`) locates records by the canonical worktree root. Writers acquire the cross-process worktree lock, and each commit atomically saves the recoverable state and its event. The read path supplies current state, history and aggregate metrics. Readers can see the latest committed record while a stage runs. The host and CLI load this module separately.

##### Local SQLite

Each worktree with run records has two local SQLite database files outside the worktree. `runs.sqlite` contains run snapshots and stage events. `lock.sqlite` provides cross-process exclusion for writes. The host process reads and writes through Run store, and the CLI process uses the same module for read-only queries. The calling process opens the database with `node:sqlite`. See [Local persistence](#local-storage) for directory and transaction details.

##### Factory CLI

The CLI (`bin/factory.mjs`, `src/cli/`) runs in a separate process. Installation and removal use the host's plugin manager to update registration in the Host profile. Diagnostics use Git workspace to inspect project state and Run store to query status, history and metrics. The host session initiates workflow advances, role execution and authorization requests.

#### Host integrations

Each host implements the Host binding in Figure 03 through its own tool entry point and manages role sessions for the current run. Missing capabilities stop the affected operation with a reason for the main session.

##### DSH

The current integration uses the Web profile for DeepSeek Harness (DSH). At installation, the Factory CLI uses DSH’s plugin manager to link and register the bundled `src/dsh/` plugin. Its configuration patch declares the Factory preset. Cordis loads the plugin when DSH loads the Web profile. With the preset selected, the plugin [assembles the DSH binding as described below](#dsh-host-binding).

For example, a developer opens a local Git project in DSH Web, selects **Factory**, and asks to fix a date filter that drops the last day. The main session calls Factory tools to clarify the date boundary. DSH creates child sessions as needed for implementation and independent review, and runs project checks under confinement. The reviewer should explain how the change includes the last day and excludes the next one. The developer can check progress or stop the run in the same session.

DSH looks for bundles in its own installation first. An older package with the same name can shadow the profile link. The manifest in `src/dsh/package.json` therefore gives the bundled plugin a distinct name, `@zlink-cloudtech/software-factory-dsh`. The CLI checks the composed preset before installation and verifies the link target afterwards. Users install a single npm package.

| Unit | Responsibility and boundary |
| --- | --- |
| Factory CLI (`bin/factory.mjs`, `src/cli/`) | Uses DSH’s plugin manager for installation and removal. Checks for conflicts in a temporary profile before installation and verifies registration and link ownership. Diagnostics read configuration. Run queries use Run store |
| Factory plugin (`src/dsh/cordis.patch.yml`, `src/dsh/plugin.mjs`) | Declares one `@deepseek-ai/dsh-agent-preset` combining project instructions, file tools, questions and Factory tools. Registration stays in the preset scope and preserves the default preset, model and permissions |
| DSH bindings (`src/dsh/bindings.mjs`, `src/dsh/roles.mjs`) | Implements the five Host binding operations and maintains role child session permissions and execution records |

<a id="dsh-host-binding"></a>

###### DSH Host binding

When Cordis loads the Factory preset, `apply(ctx)` creates `scope = roleScope(ctx)` for that preset generation and adds Factory tools through `ctx.tools.register`. On a main-session tool call, `src/dsh/plugin.mjs` reads `exec.agent.session` and the local working directory. It creates the call’s adapter with `bindHost(ctx, scope, exec, workspace.root)` and passes it as `host` to the Run service. The adapter looks up DSH’s native `spawn` provider when dispatching a role.

![DSH Host binding assembly sequence](images/04-DSH-Host-binding.png)

**Figure 04 · DSH Host binding assembly**　Tool registration takes place when the preset loads. The loop shows the creation and injection of a binding for each main-session tool call. Solid arrows indicate calls and dashed arrows indicate returns.

| Common operation | DSH implementation |
| --- | --- |
| `assertLocal` | `scope.local` uses `ctx.workingDirectory` and `ctx.sandboxPolicy.resolve` to verify the local root, policy and executor capabilities |
| `delegate` | Checks capabilities such as structured results and delegation depth limits through `ctx.subagents.getProvider('spawn')` and starts a child with an output schema through `ctx.subagents.startActivation`. Waits for the result, cleans up the handle and releases the child session’s permissions |
| `check` | Uses `ctx.shell.resolve` and `ctx.shell.execute` to run the sandbox probe and confined project check in the worktree. Verifies and converts the receipt |
| `ask` | Calls `ctx.userQuestions.ask` to display one clarification question in the original main session |
| `confirm` | Calls `ctx.approval.request` to request one-time authorization using the current tool name and `callId` |

The DSH registry loads the plugin tree eagerly. Multiple sessions share a preset generation. The plugin distinguishes callers by host-assigned or host-confirmed session identity. A single plugin-wide role variable would mix those sessions. The main session sees only workflow and question tools. Planning, implementation, review and repair each use a fresh native `spawn` child that inherits the parent’s preset generation. Children share project files and have separate contexts. Only implementation and repair have native `write` and `edit`.

The plugin filters tools by session with `ctx.tools.setRoot` and checks identity, paths and permissions before dispatch with `ctx.tools.guard`. Prompts alone cannot enforce permissions. Unregistered children, expired bindings and remote working directories cannot operate on the project. Tool result events supply observations. Factory rules decide workflow outcomes.

Host behavior was checked against `deepseek-harness@8b133e3a0462ac41375188a67742def1bd30c9b0` and the source shipped with `@deepseek-ai/dsh@0.3.0-rc.3`. Version `0.3.0-rc.3` defines the runtime contract.

Tests with a scripted model in an isolated Web profile verified preset loading, session-specific tool filtering, native file writes, structured results and cancellation. These results cover only host behavior. They do not establish how well a real model completes tasks.

The DSH integration requires the Web tool registry and local `spawn`. DSH `0.3.0-rc.3` declares a Node.js range of `^24.22.3 || >=26.13.1`.

##### Codex and Claude Code

These hosts are awaiting integration. Each needs its own binding to connect sessions, permissions and project checks to Factory.

#### Deployment prerequisites

The current implementation requires Git, Node.js and a local disk. The user works at the project root with dependencies prepared and `workspace-write` permissions. The project must provide an automated check that runs under confinement. Factory does not install project dependencies or escalate privileges.

<a id="flows"></a>

## Key flows

<a id="pipelines"></a>

### From request to local changes

The main session continues with the run ID and revision returned by Factory. One call starts at most one role or one check. The stored state determines the next step. The user does not supply roles, scripts or commands. If the model stops between stages, the user can say “continue” in the original session to pick up from the record.

![Delivery sequence](images/05-Delivery-sequence.png)

**Figure 05 · Delivery sequence**　Orange denotes the host and green the Factory modules. Solid arrows show calls and dashed arrows show returns. The diagram omits the preset entry and Git reads. The loop represents successive calls from the DSH main session. It pauses for user input or a blocker. The interruption return assumes the host can still finish cleanup.

| Stage | Evidence and next step |
| --- | --- |
| Start | Require a clean local worktree, a baseline commit and an available check entry. Reserve the worktree for this run, bind the main session, record the baseline commit, branch, index and worktree fingerprint, then enter `plan` |
| Plan `plan` | A read-only child inspects the project and drafts a specification using the packaged delivery skill. A business decision leads to `clarify`. Factory shows the recorded question through DSH and carries the answer and draft into replanning. Validated sections, traceable sources and an acceptance mapping lead to `build` |
| Build `build` | A fresh child changes the project and tests according to the acceptance mapping. If the worktree root's `AGENTS.md` explicitly requires tests first, Factory permits writes to other files after confirming that at least one planned regression test was written. Factory verifies the changes, records the candidate fingerprint and enters `check` |
| Check `check` | The host executes the project check selected from the baseline. Only a successful normal exit leads to `review`. An ordinary test failure leads to `repair`. Sandbox failures, timeouts or file changes stop progress |
| Review `review` | A fresh read-only child reads the candidate diff and supplies a verdict and evidence per criterion ID. Findings lead to `repair`. Only full acceptance on the fingerprint that passed the check leads to `ready` |
| Repair `repair` | A new child addresses the failure. Factory verifies the changes and updates the fingerprint, invalidating previous checks and reviews. Return to `check` and request a fresh review on success. A run allows at most two repairs |
| Finish | `ready` applies only to the candidate at that point. The main session reports changed files, acceptance evidence and the check outcome. Later edits preserve historical records but cannot inherit the old verdict |

The tests-first gate checks write order. Check receipts and independent review establish whether the test ran and reproduced the original defect.

On every ordinary advance, after acquiring the worktree lock and before executing the stage, Factory compares the baseline commit, branch, index and worktree fingerprint with the last recorded values. Any mismatch puts the run in `blocked` and preserves the previous record and files.

At stage end, the baseline commit, branch and index must be unchanged. Only `build` and `repair` may change the worktree fingerprint. Both must produce actual changes. Factory compares each Git change since stage start with the host’s record of actual writes during that stage. Only changes permitted for that stage and supported by its write records may enter the candidate. Failed verification puts the run in `blocked`.

For example, the check passes but the reviewer notices that no test covers 23:59 on the last day. A repair child adds the boundary case. Factory fingerprints the new candidate, runs the check again and requests another read-only review. The first check cannot support the second candidate.

### Concurrency, interruption and recovery

- **Concurrent calls and retries**　Every mutation acquires the worktree lock before checking the run, ownership and revision. A competing call gets a busy response immediately. After a lost reply, read status first. Stale revisions cannot repeat a committed stage.
- **Child cleanup**　Forward user cancellation to the check or a child still starting up. Once Factory has a child handle, it must await `dispose()` on success, error and cancellation. On cancellation, call it immediately. Revoke the binding once execution and cleanup have both settled. Cleanup failure puts the run in `blocked` even when `result` succeeds. Cancellation also blocks the run and preserves the files.
- **Process exit**　Factory commits the stage start separately before execution. A host crash releases only the OS lock. The unfinished run retains its persistent worktree reservation. An abnormal check process exit or uncertainty about surviving processes also keeps the reservation in place. Reacquiring the lock cannot trigger automatic replay or let a new run take over.
- **Inspection and authorization**　Before resuming or closing, the operator must first confirm that no processes remain and inspect the baseline, branch, index and worktree. The operator then authorizes that specific action through DSH. Only `allowed-once` permits the action. Otherwise the reservation and files remain intact.
- **Resume or close**　Only the original session may explicitly retry a recoverable interruption, once the fault is resolved and the workspace matches its state at stage start. Partial writes, baseline drift, invalid results and exhausted repairs block the run. If recovery is impossible or the original session is gone, use the procedure above to close the run through the Factory preset. Recording `closed` releases the reservation, preserves all files and grants no pass. A new run still requires a clean baseline.

<a id="data"></a>

## Data model

### Runs, candidates and evidence

![Evidence model](images/06-Evidence-model.png)

**Figure 06 · Evidence model**　Green denotes data managed by Factory. The filled diamond marks the owner of a record. Numbers indicate multiplicity. A run can have several candidates, each with its own check and review. Interrupted attempts produce events without occupying the slot for a completed result.

| Object | Stored data | Invariant |
| --- | --- | --- |
| Run | Run ID, main session ID digest, request summary, clarifications, baseline, check entry, stage, revision, pending attempt and blocker | Each durable change increments `revision`. Only `ready` and `closed` release the reservation |
| Plan | Goal, scope, non-goals, sources and assumptions, verifiable acceptance criteria and tasks referencing criterion IDs | IDs are unique and tasks and criteria cover each other. Clarification retains the draft and answers bound to a field and question ID. The plan freezes on entering implementation |
| Candidate | Round, writer session ID digest, changed files and fingerprint | The first round is 1. Each valid repair adds a round. Earlier rounds remain for traceability |
| Check | Check entry, candidate fingerprint, exit code and duration | Only a normal host-reported exit counts. A nonzero exit can inform a repair |
| Review | Reviewer session ID digest, candidate fingerprint, per-criterion decision and evidence, findings and verdict | Each criterion ID appears exactly once. Review must be independent of the writer. Only a pass for the current candidate counts |
| Event | Run ID, revision, time, kind, attempted stage, resulting stage, candidate round, reason code, duration and denied tool count. Completed checks and reviews also record an exit code or verdict | Ordered by revision within a run. Each state commit appends one event. A monotonic clock measures stage duration. Timestamps locate events in time |

A finalized specification includes at least one traceable fact from a file read by the planning session, a fact retained from a recorded draft, or a bundled official reference. The host and independent review verify factual accuracy and test quality. Records from the previous version remain queryable, and unfinished runs can still close with authorization. A previous run with no finalized specification can replan under the new contract. An existing plan from the previous version cannot satisfy the new implementation gate.

Factory stores the planning skill's name, specification contract version and content digest. Where an integration has a bundled official reference, the specification binds the host discovery path, criterion ID and verification method. A repository-scoped Codex skill uses the repository's `.agents/skills`. An explicitly global-only installation uses the documented `$HOME/.agents/skills`. Acceptance verifies skill discovery in the target Codex host, for example by checking the skill name and path through App Server `skills/list`. After recording the specification, Factory requires project check and independent review receipts to establish the result.

Operational queries separate current run states from past attempts. Pending attempts form a subset of active runs. Only attempts with a recorded duration contribute to stage timings. A nonzero exit on the last check still counts as a failed check when it leads to `REPAIR_LIMIT`. This preserves the blocking reason and makes rework visible even after a successful delivery.

### Establishing candidate identity

The baseline includes the `HEAD` commit, branch reference and a digest of Git index entries. Factory takes tracked changes and non-ignored new files reported by Git, orders them by relative path and records their type, executable bit and raw byte digest. These details and the baseline form a SHA-256 fingerprint. Recalculation reads file contents so a same-name, same-size edit changes the fingerprint. This version accepts only ordinary text file changes within the permitted scope.

The writer’s tool results supply actual paths and post-write contents. Factory compares changes during the stage with the final observed write digests. Factory supplies the fingerprint for checks and reviews. The model cannot set it. Dependency directories, ignored artifacts, external services and environment variables fall outside the fingerprint. Matching fingerprints establish candidate consistency at observation points. They cannot establish a reproducible test environment.

<a id="local-storage"></a>

### Local persistence

Run store opens the database files in the calling process using Node.js’s built-in `node:sqlite` module. The run directory is `~/.software-factory/v1/<workspaceKey>/`. The key is the SHA-256 digest of the canonical worktree root. The directory and files are private to the current user. Switching branches in the same worktree retains the records. Moving the project or switching OS users selects a different record space.

- `lock.sqlite` holds a `BEGIN IMMEDIATE` write lock for one mutation across processes. Closing the connection releases the lock. There is no timeout-based inference that an owner died.
- In `runs.sqlite`, the `runs` table stores resumable JSON snapshots and `events` appends records by run and revision. Stage start and settlement use separate short transactions. Readers can see the last committed state while a stage holds the worktree lock. Unrecognized formats, versions or integrity failures stop writes and preserve the existing data.
- Requests, plans, filenames and review evidence may contain private project details. Factory keeps full model conversations, complete patches, environment variables and raw command output out of the event table. Routine diagnostics expose only identifiers, stages, reason codes and statistics. DSH manages its own session retention.

<a id="interfaces"></a>

## Interface design

### Main session tools

The preset ID is `software-factory` and its display name is `Factory`. The main session accepts a conversational request. When clarification is pending, Factory calls DSH’s question service using the recorded wording, options and field. These are model-facing contracts. Users describe the outcome they want.

| Tool | Parameters | Result and limits |
| --- | --- | --- |
| `factory_start` | `request` | Records a request summary and returns the run ID, revision and `plan`. An unfinished run prompts a status lookup |
| `factory_status` | None | Reads the latest run for this worktree. The owner can retrieve the plan and next step. Other sessions get only a summary to identify the reservation and request closure |
| `factory_step` | `id` and `revision` | Advances the current stage. Clarification uses the original DSH answer. The main session cannot supply an answer, target stage, check outcome or approval |
| `factory_resume` | `id`, `revision` | After inspection and one-time DSH authorization, restores a recoverable interruption to its pending stage. Execution requires another step |
| `factory_close` | `id`, `revision` | Closes an unfinished run after one-time DSH authorization. Another Factory main session in the same worktree can initiate closure. Finished records cannot change |

Mutating tools reject unknown fields. Stable reason codes distinguish invalid input, stale revisions, busy worktrees, drift, missing capabilities and failed gates. Read the latest revision before retrying. Only DSH supplies session identity, working directory, cancellation signal and `approval.request` outcome.

A clarification answer must match the pending question ID and contain either one offered choice or nonempty free text. Factory binds the original answer to the corresponding specification field. On an empty answer, dismissal or timeout, Factory keeps the pending question, draft and run revision, and stops the current advance. It shows the question again only after the user explicitly asks to continue.

### Role and host contracts

DSH bindings obtain the local root from `ctx.workingDirectory` and start native `spawn` children with `ctx.subagents.startActivation`. They set `delivery: 'caller'`, `maxDepth: 1` and a distinct `childId`. Task input contains only the material the role needs. Accepted results require `stopReason === 'completed'`, a match against `outputSchema`, Factory semantic validation and successful handle disposal.

| Role | Available operations | Submission via `structured_output` |
| --- | --- | --- |
| Planning | `factory_files`, `read` | A draft specification with a clarification question, or a complete specification with an acceptance mapping |
| Implementation and repair | Planning reads plus `write` and `edit`. Repair also has candidate diffs | A change summary. Factory compares writes observed through `tools/result` with the files |
| Review | Planning reads and `factory_diff` | A decision and concrete evidence for each criterion ID, plus outstanding findings. Factory verifies that all candidate diffs were read before computing the verdict |

`factory_files` lists permitted project files. `factory_diff` returns a candidate diff one file and page at a time. Reviewers must read every page of every changed file and submit `structured_output` in a later model response. A single response can request multiple tools, so a verdict written alongside a request for more evidence cannot take that evidence into account. Factory uses DSH’s `toolStep` to distinguish responses and rejects a verdict submitted in the response that requested the last page.

Children cannot call main-session controls, use a general shell, request escalation or delegate recursively. Ordinary chat text cannot serve as a role result. A zero-depth `rewind` session created by retracting a message has a new identity and cannot inherit the original session’s right to advance a run.

### Project checks

If the baseline tracks `scripts/check`, run it with `sh scripts/check`. If the file is empty or contains only whitespace and full-line comments, return `CHECK_MISSING` and refuse to start. Only when the baseline does not track that file does Factory select `npm run check` or `npm test`, in that order, from a tracked `package.json`. Refuse to start if neither is available. Pin the selected command and protect entry files. Maintainers must verify that the script actually checks project behavior.

DSH’s `ctx.shell.resolve` and `ctx.shell.execute` run the check in the foreground at the local project root, using the session’s workspace-write policy without extra writable roots. Accept an exit only with full sandbox enforcement, no denial, no timeout, no abort and no terminating signal. Both child sessions and checks have deadlines.

### Maintenance commands

`factory install dsh` and `factory uninstall dsh` manage only this package’s Web registration and support `--dry-run`. Keep the package location available and remove its link before moving it. `factory doctor` diagnoses the host, installation ownership and project prerequisites. `factory status`, `factory history` and `factory metrics` read the latest run, stage events and project aggregates respectively. They support `--json`. Diagnostics and queries cannot advance stages or grant authorization. See `factory help` for other read-only utilities.

<a id="risks"></a>

## Risks and mitigations

### Risks and protection boundaries

The table distinguishes rules for Factory to enforce, host capabilities and maintainer responsibilities. See [Quality and testing](quality-and-testing.en.md) for coverage and [Operations](operations.en.md) for incident handling.

| Risk | Control and residual limits |
| --- | --- |
| Duplicate preset, configuration override or version mismatch | Check the DSH version, composed configuration and link ownership before installation. Preserve user configuration on conflict. Static checks cannot establish runtime activation. Exercise the real Web registry and sessions separately |
| Role escalation, plugin reload or reopened child | Restrict tools by preset scope, parent and child identity and an active binding. Deny unknown children, escalation and out-of-bounds paths. Never transfer permissions from a call still being cleaned up. Other in-process plugins remain trusted |
| A local executor ignores sandbox parameters | Check executor capability and probe confinement with a harmless command before running project scripts. Verify the sandbox receipt again afterward. Missing or partial enforcement blocks the run. File write restrictions do not isolate the network or hide credentials and readable files. Run only trusted projects |
| Concurrent user or process edits | Verify the worktree before, between and after stages. Check file boundaries and observed writes. Reject links, out-of-scope and protected paths. The lock coordinates Factory calls only. It cannot prevent a malicious process under the same account or detect every transient edit that is reverted |
| Crash, full disk or damaged records | Commit the start and settlement separately. A failed commit cannot report success. Preserve the worktree and records and treat the stage as interrupted. Operators stop relevant sessions before backup or restore. Age alone never justifies removing a lock file |
| Wrong review or weak tests | Require the reviewer to read diffs and justify each criterion. Factory can enforce only mechanically verifiable conditions. Independent sessions may use the same model and tests may miss behavior. Maintainers still need to inspect high-risk changes |
| Log exposure and storage growth | Build routine views from fixed event fields and bound model inputs and results. Keep records private to the user and treat backups as private project data. This version does not automatically purge history |

<a id="orca-run"></a>

### Refactoring scope

Migration starts from `software-factory@223a44ba2d5940697844ca72edc350cfc70d3e0b`. The first release switches directly to the new runtime contract without a compatibility layer for earlier versions. New runs ignore old tickets, configuration, roles and generated artifacts. Maintainers should stop old processes, back up their data separately and remove previously installed presets. Installation will not take over or delete other packages.

| Baseline implementation | Target owner and treatment |
| --- | --- |
| Multiple runners, Orca groups, role presets and command-line dispatch | Remove multi-host installation and group collaboration. DSH bindings adapt the current Web session. Planning, implementation, repair and review are roles within one preset |
| Queues, pipelines, remote issues, distributed workers, automatic merging and approval backends | Remove scheduling and forge integrations. Run service advances serially within the worktree and requests one-time DSH authorization where needed. This repository’s own PR rules apply independently |
| Legacy specifications, acceptance, candidate commits and worktree allocation | Workflow rules own planning and evidence. Git workspace observes the selected worktree. Factory creates no additional checkout and makes no commits for the user |
| Ticket storage, Web dashboards, metrics server and CLI | Run store keeps local events. DSH provides interaction and the CLI provides operational queries. Repository checks, documentation checks and packaging run in development |

### Limitations and pending review

This version does not guarantee cross-machine locking, migration of old sessions, compatibility with other DSH versions or continued execution after host exit. Verify sandbox availability on each deployment platform. A scripted model can exercise the workflow contract. Real-model decomposition, defect detection and continued tool use need separate evaluation on representative projects.
