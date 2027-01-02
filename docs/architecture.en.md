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
| Git worktree | The local Git checkout selected by the developer, containing project files and candidate changes for the run. Git workspace is the Factory component that observes that directory and its Git state in read-only mode. See [Worktree and candidate consistency](#worktree-evidence). |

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
| Factory CLI | Installs and removes the DSH Web plugin, manages global settings, checks prerequisites and queries local run records in read-only mode |
| DSH · Cordis | The plugin-loading environment inside the DSH process where the Factory plugin runs |
| Factory plugin | Limits tools by role, applies workflow rules to determine the stage, verifies the candidate and acceptance evidence, and writes run records |
| Local SQLite | Stores run state, events and lock files by worktree under the current user's home directory |

The Factory plugin reads and writes SQLite in the agent host process. The Factory CLI queries it in read-only mode in its own process. No database service is required. See [Local persistence](#local-storage).

<a id="components"></a>

## Overall architecture

<a id="domain-view"></a>

### Domain architecture view

The product manager translates a request into a verifiable specification. The architect turns the confirmed specification into ordered tasks. The maintainer receives cumulative local changes with a project check receipt and independent review evidence for the same candidate.

#### Roles

A role defines the work to perform in a stage, the worktree permissions it needs, and the result it hands off. The main session collects the request, asks Factory to advance the run, and reports the result. Factory assigns a role based on the current stage, and each role execution uses a separate child session. The five roles share a single Factory preset. At runtime, Factory reads each role’s task prompt and allowed tools from the [bundled role definitions](../teams/factory.json).

| Role | Worktree access | Output |
| --- | --- | --- |
| Product manager `product` | Read-only | Investigates user needs and system constraints. Defines scenarios, scope, exclusions, facts, assumptions and verifiable requirements. Requests clarification or proposes a specification for confirmation |
| Architect `architect` | Read-only | Analyzes the impact of the confirmed specification and designs the solution, iterations, dependencies and dispatch order |
| Implementation `build` | Task-scoped writes | Each child implements one task and hands off its changes and summary |
| Review `review` | Read-only | A fresh session independently assesses a design or evaluates cumulative outcomes at an iteration boundary |
| Repair `repair` | Authorized writes | Addresses a failed check or review finding to produce the next candidate for checks |

The host runs the project checks and supplies the actual check receipts. The developer answers clarification questions, and the project maintainer decides whether to merge the local changes.

For how roles share model settings across hosts, see [Factory Config and role models](#factory-config).

#### Delivery flow

![Domain architecture](images/02-Domain-architecture.png)

**Figure 02 · Domain architecture**　Green activities are performed by roles, orange marks the project checks run by the host, white marks activities involving the developer, and grey marks workflow decisions or states. Solid arrows show the handoff order. Square brackets indicate branch conditions, and guillemets label what is handed off.

The developer confirms the product specification. The architect designs the solution. Factory validates task coverage and dependencies before independent design review. After approval, Factory dispatches tasks automatically, checks every round and independently reviews cumulative results at each iteration boundary.

Each specification allows an initial design and two revisions. Each build round has a separate allowance of two repairs. Exhaustion leads to `blocked`. The diagram shows the main handoffs and repair path. See [Key flows](#flows) for revisions and recovery.

<a id="technical-view"></a>

### Technical architecture view

The Factory plugin and Host binding implement the domain roles through child sessions and tool permissions. Run service initiates each stage. Workflow rules determine whether to advance based on check receipts, review evidence and candidate identity. Git workspace verifies the candidate change, and Run store preserves run state and evidence. The selected host performs edits and project checks. The Factory plugin and Run service respond to tool calls from the main session inside that host process. Each call advances at most one stage.

![Module dependencies](images/03-Module-dependencies.png)

**Figure 03 · Module dependencies**　The agent host process is on the left, the Factory CLI process is on the right, and local configuration and resources are in the middle. Solid green arrows show runtime calls and data access, solid black arrows show CLI diagnostics and read-only queries, and dashed grey arrows show plugin registration, configuration, or interface realization. The hollow triangle points to the Host binding interface.

`Agents` passes the main-session tool call to the Factory plugin. The plugin creates a Host adapter that implements Host binding for that call. The diagram calls it `adapter`. The plugin passes that same adapter to the Run service as `host`. The Run service uses the binding for host operations and applies Workflow rules to advance the stage. The host edits the Git worktree and runs project checks. Git workspace reads the worktree to verify its state. The Factory CLI manages plugin registration through the Host profile. Each process loads Git workspace and Run store separately and opens the same worktree’s Local SQLite files through Run store. The host side reads and writes, and the CLI side opens the files read-only.

#### Component design

<a id="host-binding"></a>

##### Host binding

Host binding adapts the Agent host to the Run service. Factory defines when to start role work or a project check and how to accept the result. Creating child sessions, limiting tool permissions, running sandboxed commands and asking the user questions require the current host's interfaces. Those interfaces and result formats can differ between hosts. The binding keeps these differences in the host integration so each host can use the same stage order and acceptance rules.

**Association and assembly**　When the main session calls a tool, the host entry point selects an adapter implementation and creates a binding for the current session, tool call and verified worktree. It passes that binding to the Run service as `host`. Each tool call gets its own binding. The host uses its registration mechanism to load plugins, presets and tool entry points. A role child session uses only the permissions registered for that dispatch.

**Interface definition**　Host binding provides the operations below. The Run service verifies local execution conditions before dispatching role work or checks. It selects an operation according to the current stage and validates the result. Operations in progress can receive a stop notification.

| Operation | Input constraints and result |
| --- | --- |
| `assertLocal` | Verifies that the current session’s working directory and its `workspace-write` policy root match the bound local worktree, and that file and command executors advertise sandbox support. Reports `CAPABILITY_MISSING` if verification fails |
| `capacity` | Reports free child slots in the main session tree. Without a capacity API, start one child at a time |
| `delegate` | Dispatches a role by stage and child identity. The worktree view restricts access and verifies writes. Returns role output, identity digest, paths read and inspected diff paths |
| `check` | Runs the Factory-selected check command in the worktree sandbox. Verifies sandbox enforcement before execution. Returns a receipt with the exit code, sandbox status, whether the command timed out or was cancelled, and any system signal that terminated it. The receipt may include failure hints. A normal nonzero exit still produces a receipt |
| `ask` | Shows the Factory-provided question and options in the original main session and returns one response. The Run service checks the question identity and accepts one choice or free text when no choice was selected |
| `confirm` | Asks an operator through the current host for one-time authorization to resume or close. The request is tied to the current call and the run identity and revision in the summary. The Run service verifies that the host grants one-time authorization |

The adapter enforces the [role output contract](../src/contract.mjs) for each stage. Factory verifies check receipts against the [check rules](../src/core/rules.mjs).

Before dispatch, the adapter registers tool permissions for the child session’s identity, role and worktree. The Run service gives each role stage a 10-minute deadline, including child session startup and waiting for the result. If the user cancels the current tool call or the stage reaches that deadline, the Run service tells the host through the adapter to stop the dispatch. That notification applies during startup and execution.

If a stop notification arrives after the child session starts, the adapter asks the host to end the session and waits for the host to report how the session and cleanup ended. The adapter also cleans up after normal completion. Before the operation ends, it removes the registered permissions, even if startup or cleanup fails.

For example, when implementation begins, the Run service records the stage start and calls `delegate`. The binding starts that stage's child session. Tool guards restrict write paths, and tool results record actual writes. The child submits a structured result. After host cleanup, the Run service verifies that the Git changes match the observed writes, and Workflow rules decide whether the run can advance to checks. If the host lacks a required capability or child cleanup fails, the binding returns an error and the Run service marks the stage as blocked.

##### Run service

The Run service (`src/core/run.mjs`) advances the workflow within a tool call. When advancing a run, it verifies session ownership and run revision under the Run store worktree lock. Before dispatching a role or check, it verifies the worktree and records the stage start. After receiving the result, it verifies the worktree again, passes the result to Workflow rules and saves the next state. Separate start and outcome commits let Factory identify an unfinished stage after a process exits.

##### Workflow rules

Workflow rules (`src/core/rules.mjs`, `src/core/design.mjs`, `src/core/delivery.mjs`) validate specifications, designs, check receipts and review evidence, then select the next stage. `src/core/dispatch.mjs` schedules child sessions according to permissions and host capacity. Reaching `ready` requires a passing check and independent review of every criterion on the same final cumulative candidate.

##### Git workspace

Git workspace (`src/local/workspace.mjs`) inspects the baseline commit, branch, index and file changes in read-only mode. Its snapshots and fingerprints let the Run service detect workspace drift and verify candidate consistency. It also supplies controlled file lists and diffs to role sessions and worktree diagnostics to the CLI. The host edits files and runs project checks in the Git worktree.

##### Run store

Run store (`src/local/store.mjs`) locates records by the canonical worktree root. Writers acquire the cross-process worktree lock, and each commit atomically saves the recoverable state and its event. The read path supplies current state, history and aggregate metrics. Readers can see the latest committed record while a stage runs. The host and CLI load this module separately.

##### Local SQLite

Each worktree with run records has two local SQLite database files outside the worktree. `runs.sqlite` contains run snapshots and stage events. `lock.sqlite` provides cross-process exclusion for writes. The host process reads and writes through Run store, and the CLI process uses the same module for read-only queries. The calling process opens the database with `node:sqlite`. See [Local persistence](#local-storage) for directory and transaction details.

##### Factory CLI

The CLI (`bin/factory.mjs`, `src/cli/`) runs in a separate process. Installation and removal use the host's plugin manager to update registration in the Host profile. Diagnostics use Git workspace to inspect project state and Run store to query status, history and metrics. The host session initiates workflow advances, role execution and authorization requests.

<a id="factory-config"></a>

#### Factory Config and role models

By default, child sessions use the main session’s model. See [Configure role models](operations.en.md#models) to set and inspect overrides.

##### Configuration ownership and inspection

Factory Config defines a common format, precedence and fallback rules across hosts. Users specify shared role models in `~/.software-factory/config.json` and override individual roles in each host’s native settings. The global file stores only explicit settings. Each model identifier takes the form `provider_name/model_name`. Factory selects the provider and model as a pair. The host manages endpoints and credentials.

This example sets global models for implementation and review. Design and iteration reviews share `review`. Other roles follow the inheritance rules.

```json
{
  "version": 1,
  "roles": {
    "build": { "model": "provider-a/model-x" },
    "review": { "model": "provider-b/model-y" }
  }
}
```

The Factory CLI provides `factory config` to inspect, set and clear global settings. A query for a specific host shows each role’s global and local values, expected model and source. Without main session context, `<session>` marks a model the host must resolve.

In DSH Web, **Plugins → Factory** shows the global value for each role. Users can inherit that value, select a model from the host’s list, or explicitly use the main session’s model to bypass the global setting. Saving updates only the local selections in the current Web profile. Restoring inheritance clears the local selection for that role.

##### Model selection at dispatch

Factory selects the first match for each role in descending priority order. The [Host binding](#host-binding) reads the host’s local settings and current main session selection, checks matches with the host and passes the selected model to the child session.

| Priority | Source | Scope |
| --- | --- | --- |
| High | Host settings | Role overrides in the current host profile |
| Medium | Factory global settings | Role settings shared across hosts for the same user on this machine |
| Low | Main session model | The user’s choice in the current host’s main session, serving as the final fallback |

Factory skips unset layers. Automatic fallback to the next layer occurs only when the host confirms before dispatch that it cannot match the specified provider or model. If the main session’s model is also unavailable, Factory reports the blocker. The host handles authentication failures, rate limits, network issues and errors during execution through its existing error handling. Every selection must satisfy the requirements for role permissions, structured results and independent review.

The DSH binding reads settings once per batch and checks registered providers and their model catalogs with DSH. It creates the child through `startActivation` with `provider: 'spawn'` and specifies the model through `agentOptions.provider` and `agentOptions.model`. Hosts that support live updates read the new settings at the next dispatch, even within the same run. Each parallel batch shares one configuration snapshot. Tasks already running keep the selection made at dispatch. Other hosts apply changes on the next run. Each host’s operations guide specifies when changes take effect.

##### Fallback notices and run records

For example, if DSH cannot match the local review setting `provider-c/model-z` or the global `provider-b/model-y` above, Factory continues the review with the main session’s `provider-a/model-x`. The main session displays a non-blocking notice listing the role, unmatched models, reasons and final selection. Repeated fallbacks for the same role, settings and reasons trigger one notice per run. Ordinary inheritance is silent.

For every dispatch, Run store records the run, stage, task, host, role, requested model and source, ordered attempts and failure reasons, and final selection and source in [local SQLite](#local-storage). DSH confirms the model requested by the child session through `llm/stream`. The `role_models` table retains the last confirmed model per dispatch and leaves it empty without confirmation. A fallback through multiple layers preserves every step and counts as one dispatch with fallback. The original records remain available after settings change.

| Query | Model information |
| --- | --- |
| `factory doctor` | Configuration and matching issues detectable before dispatch, identifying checks that require a live host |
| `factory status` | Role models, sources and fallback notices for the latest run |
| `factory history` | Selection steps, reasons for fallback and host-confirmed model for each dispatch |
| `factory metrics` | Per-role model usage counts, dispatches with fallback and their share of all dispatches for that role in the current worktree |

#### Host integrations

Each host implements the Host binding in Figure 03 through its own tool entry point and manages role sessions for the current run. Missing capabilities stop the affected operation with a reason for the main session.

##### DSH

Background information for the DSH integration

- `deepseek-harness@8b133e3a0462ac41375188a67742def1bd30c9b0`
- `@deepseek-ai/dsh@0.3.0-rc.3`
- The integration requires the Web tool registry and local `spawn`
- DSH `0.3.0-rc.3` declares a Node.js range of `^24.22.3 || >=26.13.1`.

The current integration uses the Web profile for DeepSeek Harness (DSH). At installation, the Factory CLI uses DSH’s plugin manager to link and register the bundled `src/dsh/` plugin. Its configuration patch registers both the Web settings entry and the Factory preset. Cordis loads the plugin when DSH loads the Web profile. With the preset selected, the plugin [assembles the DSH binding as described below](#dsh-host-binding).

For example, a developer opens a local Git project in DSH Web, selects **Factory**, and asks to fix a date filter that drops the last day. The main session calls Factory tools to clarify the date boundary. DSH creates child sessions as needed for implementation and independent review, and runs project checks under confinement. The reviewer should explain how the change includes the last day and excludes the next one. The developer can check progress or stop the run in the same session.

DSH looks for bundles in its own installation first. An older package with the same name can shadow the profile link. The manifest in `src/dsh/package.json` therefore gives the bundled plugin a distinct name, `@zlink-cloudtech/software-factory-dsh`. The CLI checks the composed preset before installation and verifies the link target afterwards. Users install a single npm package.

| Unit | Responsibility and boundary |
| --- | --- |
| Factory CLI (`bin/factory.mjs`, `src/cli/`) | Uses DSH’s plugin manager for installation and removal. Checks for conflicts in a temporary profile before installation and verifies registration and link ownership. Diagnostics read configuration. Run queries use Run store |
| Factory plugin (`src/dsh/cordis.patch.yml`, `src/dsh/plugin.mjs`) | Declares one `@deepseek-ai/dsh-agent-preset` combining project instructions, file tools, questions and Factory tools. Registration stays in the preset scope and preserves the default preset, model and permissions |
| DSH bindings (`src/dsh/bindings.mjs`, `src/dsh/roles.mjs`) | Implements the six Host binding operations and maintains role child session permissions and execution records |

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
| `capacity` | Reads the slot limit and occupancy from `ctx.subagents.capacityOf` |
| `ask` | Uses `ctx.userQuestions.ask` for clarification or specification confirmation in the original main session |
| `confirm` | Calls `ctx.approval.request` to request one-time authorization using the current tool name and `callId` |

The DSH registry loads the plugin tree eagerly. Multiple sessions share a preset generation. The plugin distinguishes callers by host-assigned or host-confirmed session identity. A single plugin-wide role variable would mix those sessions. The main session sees only workflow and question tools. Product management, architecture, implementation, review and repair each use a fresh native `spawn` child that inherits the parent’s preset generation. Children share project files and have separate contexts. Only implementation and repair have native `write` and `edit`.

The plugin filters tools by session with `ctx.tools.setRoot` and checks identity, paths and permissions before dispatch with `ctx.tools.guard`. Prompts alone cannot enforce permissions. Unregistered children, expired bindings and remote working directories cannot operate on the project. Tool result events supply observations. Factory rules decide workflow outcomes.

Tests with a scripted model in an isolated Web profile verified preset loading, session-specific tool filtering, native file writes, structured results and cancellation. These results cover only host behavior. They do not establish how well a real model completes tasks.

##### Codex and Claude Code

These hosts are awaiting integration. Each needs its own binding to connect sessions, permissions and project checks to Factory.

Factory can also handle project acceptance requirements that target Codex. For example, a repository-scoped Codex skill uses the repository’s `.agents/skills`. An explicitly global-only installation uses the documented `$HOME/.agents/skills`. Acceptance verifies discovery in the target Codex host, for example by checking the skill name and path through App Server `skills/list`.

<a id="flows"></a>

## Key flows

<a id="pipelines"></a>

### From request to local changes

The main session advances one stage per call using the run ID and latest revision. One build stage may dispatch multiple children. The host displays any questions for the developer. Between stages the developer can ask to continue in the original session.

![Delivery sequence](images/05-Delivery-sequence.png)

**Figure 05 · Delivery sequence**　The diagram starts at the Factory plugin handoff and shows how an accepted request starts a run or advances one role or check. Grey denotes the plugin, and green denotes Factory components. Solid arrows show requests and dashed arrows show returns. Run store manages the lock and records. Run service verifies run ownership and revision and requests execution through the Host adapter. After Git workspace verification passes, Workflow rules determine the next step. Clarification and recovery are described below.

| Stage | Output and next step |
| --- | --- |
| Start | Under the worktree lock, confirm that there is no unfinished run and that the local worktree is clean, has a baseline commit and offers a check entry. Bind the originating main session, save the baseline, worktree fingerprint and selected check entry, and enter `product` |
| Product manager `product` | Verifies sources and drafts requirements with numbered acceptance criteria. Enters `clarify` for a blocking decision or `confirm_spec` otherwise |
| Clarify `clarify` | Collects an answer in the original session and returns to `product` with the question, draft and answer |
| Confirm specification `confirm_spec` | DSH shows the complete specification. Only selecting confirmation advances to `architect`. Revision requests and free text return to the product manager. No answer or a timeout preserves the version |
| Architect `architect` | Maps requirements to a design. Factory checks impact sources, acceptance coverage, scheduling and write permissions. Unresolved product behavior returns to the product manager |
| Design review `design_review` | A fresh read-only reviewer checks impact, technical solution, iterations, dependencies and verification. Issues return to the architect or product manager. Passing starts implementation automatically |
| Build `build` | Assigns tasks in one round to separate children. If the root `AGENTS.md` requires tests first, each task must change a planned regression test first. Verified writes produce a cumulative candidate |
| Check `check` | Runs the baseline sandbox check after each round or repair. Success advances to the next round or to `review` after the last round of an iteration. A normal nonzero exit triggers repair |
| Iteration review `review` | A fresh child reads all cumulative diffs and verifies the criteria due now and previously. Findings trigger repair. A pass advances to the next iteration, or to `ready` after the final iteration |
| Repair `repair` | Addresses a failed check or findings within the file scope authorized through this round. Records a new candidate and returns to `check`. Previous evidence remains historical |
| Ready `ready` | The main session reports changed files, check results and review evidence. Factory releases the worktree reservation. The project maintainer reviews the local changes and decides whether to merge them. Later edits need acceptance against the new content |

The architect analyzes composite systems by subsystem, microservices by service and single services by module. The analysis can drill down into dependencies, compatibility and regression scope. The first iteration delivers a verifiable MVP. Add iterations as needed to cover every confirmed requirement. Assign each criterion to one due iteration and at least one task in that iteration.

Each design permits up to 24 tasks and 32 distinct write paths. The cumulative candidate remains subject to the run file limit. Number rounds consecutively from 1 per iteration. Dependencies must precede a task in the same iteration or belong to an earlier iteration. Separate shared writers and consumers of sibling outputs into different rounds. Each round should leave a checkable project. Tests first proves write order only. Verify the check receipt and independent review.

Factory registers the round under one worktree lock and batches children according to host capacity. Sibling write paths are inaccessible throughout the round. After all children settle, Factory reconciles changes with observed writes. Before writing, a builder or repairer may return a design or product issue to the responsible role. Preserve prior candidates and task records, redesign remaining work and repeat design review. Changed requirements require renewed confirmation. Partial writes block progress and remain on disk.

Before executing a role or check, the Run service compares the baseline commit, branch, index and worktree fingerprint under the worktree lock. Drift puts the run in `blocked` and preserves files and history. If the host returns a result and execution has not been interrupted, the Run service rechecks the worktree before deciding whether to accept that result. The baseline commit, branch and index must still match the saved record. Only build and repair may change the fingerprint, and both must produce actual changes. The Run service compares each Git change with actual writes recorded by the host during that stage. A change can enter the candidate only if that stage permits it and a write record supports it. Sandbox failures, timeouts, candidate drift or incomplete review evidence put the execution stage in `blocked`. Factory checks the worktree before showing a clarification question and again before saving a valid answer. Drift rejects that clarification call and preserves the prior record.

For example, the first check passes but the reviewer notices that no test covers 23:59 on the last day. The repair role adds the boundary case. Factory checks the new candidate again and dispatches another read-only session to review it. The first passing check applies to the original candidate.

### Concurrency, interruption and recovery

- **Concurrent calls and retries**　Acquire the worktree lock before mutating a run. While it is held, other mutation requests get a busy response, and queries can still read the latest saved state. If a caller loses the response, read status first. Factory verifies the run ID and revision before allowing the next operation.
- **Cancellation, timeout or cleanup failure**　Once a role or check has started, the Run service asks the host through the Host adapter to stop cancelled or timed-out work and waits for the host to finish cleanup. When Factory can save the outcome, the run enters `blocked` and worktree files are preserved. Cleanup failure also blocks the run even if the child returned a valid result. See [Host binding](#host-binding) for revocation of role permissions.
- **Unfinished stage**　The stage start and outcome are saved separately. If the host exits or saving the outcome fails, a recorded stage with no outcome retains its worktree reservation. If a later ordinary advance acquires the lock and finds this record, it marks the run interrupted and blocked. Inspect processes and the worktree before deciding to resume or close.
- **Resume**　Only the original main session can request to resume a recoverable stage. The operator resolves the fault, confirms that no processes remain, inspects the worktree and grants one-time authorization through the host. The Run service verifies that the worktree still matches the saved record both before and after approval. Resuming makes the interrupted stage eligible for execution on the next advance.
- **Close**　If partial writes remain, the blocker is unrecoverable or the original session is gone, the operator can request closure from a Factory session in the same worktree. After inspecting processes and files, authorize the action once in the host. Recording `closed` releases the reservation and preserves local files. A new run still needs a clean baseline. See [Handle a blocked or interrupted run](guide/README.en.md#recovery) for the procedure.

<a id="data"></a>

## Data model

### Runs, candidates and evidence

![Evidence model](images/06-Evidence-model.png)

**Figure 06 · Evidence model**　White denotes Git worktree, a project resource. Green denotes data managed by Factory. A filled diamond marks ownership, and the numbers show how many records can be associated. Each run belongs to one worktree. A worktree can retain the history of several runs and has at most one unfinished run at a time. Each candidate can store at most one check result and one review result.

| Object | Contents | Invariant |
| --- | --- | --- |
| Git worktree | Local project files and actual changes left by stages | Each run belongs to a worktree root, and Factory stores the run records outside that worktree |
| Run | Run ID, main session ID digest, request, product draft, pending question and clarification answers, baseline, check entry, stage, revision, unfinished stage and blocker | Each saved state increments `revision`. Only `ready` and `closed` release the reservation |
| Product spec | Version, goals, scenarios, scope, constraints, sources, assumptions, criteria and confirmation | Confirmation is tied to the run, version and exact content |
| Technical design | Specification version, impacts, solution, iterations, tasks and independent review | Only a reviewed and accepted version may dispatch |
| Candidate | Design version, iteration, build round, repair count, cumulative files and fingerprint | Every build round and repair creates a candidate |
| Task execution | Task ID, child identity digest, changed paths and handoff summary | Each candidate records one or more independent writers |
| Check | Check entry, candidate fingerprint, exit code, duration and brief failure hints | Records a check result after sandbox and normal exit verification. A nonzero exit can inform a repair. If no valid result exists, the stage record captures the execution |
| Review | Reviewer session ID digest, candidate fingerprint, per-criterion judgment and evidence, findings and verdict | The review session is independent of the writer and reads the complete diff. Each criterion ID appears exactly once. Only the pass for the current candidate can support delivery |
| Event | Run ID, revision, time, kind, attempted stage, resulting stage, candidate round, reason code, duration, executing session ID digest and denied tool count. A valid result adds an exit code or review verdict | Ordered by revision within a run. Each saved state appends one event. A monotonic clock measures stage duration. Timestamps locate events in time |

Final specifications cite files actually read, facts retained in drafts or supplied official references. Older runs remain queryable. Unfinished legacy runs allow authorized closure only. Advancing or resuming returns `SPEC_REQUIRED`.

Factory stores the delivery skill’s name, version and content digest. Project acceptance that uses a bundled official reference also connects the target host’s discovery path, criterion ID and verification method in the specification. A finalized specification still requires project check and independent review evidence.

Operational queries separate current run states from past attempts. Pending attempts form a subset of active runs. Only attempts with a recorded duration contribute to stage timings. A nonzero exit on the last check still counts as a failed check when it leads to `REPAIR_LIMIT`. This preserves the blocking reason and makes rework visible even after a successful delivery.

<a id="worktree-evidence"></a>

### Worktree and candidate consistency

The Git worktree provides a common local place to execute the run. The host writes files and runs checks there, and the reviewer reads the diffs there. Factory uses the canonical root to locate run records and the lock. The existing Git checkout is sufficient. A candidate is identified by verified local changes and their fingerprint. The files remain in the worktree for maintainer inspection.

| Verification | Basis |
| --- | --- |
| Verify the worktree before execution | Host binding checks that the current host directory and sandbox root refer to this worktree. Run service compares the baseline commit, branch, Git index digest and worktree fingerprint with the run record. Drift prevents execution against the recorded state |
| Reconcile writes after build or repair | Compare the worktree at the beginning and end of the stage. Every file change needs an authorized write record for that stage. Factory checks the actual path reported by the tool against the authorized target, compares the digest of each file’s final write with its contents on disk, and verifies executable permissions. Verification fails if a record is missing, the write was to a different path or an editor changed the file again afterward. Factory preserves the files and declines to record a candidate when verification fails |
| Tie checks and reviews to the same candidate | Verify the worktree before execution. If the host returns a result and execution has not been interrupted, recheck the worktree before tying valid results to the candidate fingerprint computed by Factory. A passing check and an independent review must refer to the same fingerprint. If a check script changes a candidate file, that check cannot count as a pass for the original candidate even with a zero exit code |

The fingerprint covers the baseline and Git-visible changes, recording content digests and executable bits by relative path. Recalculation reads actual file contents. Dependencies and artifacts ignored by Git, external services and environment variables fall outside the fingerprint. Git-visible changes in restricted directories still fail verification. The comparison covers the points at which Factory reads the worktree. Environment reproducibility depends on project dependencies and execution conditions.

<a id="limits"></a>

#### Candidate limits

A candidate may add or edit up to 32 Git-visible regular UTF-8 text files and must preserve existing executable bits. The limits are 512 KiB per file and 2 MiB of diff per file. Links, deletions, renames, binary files, hidden paths, dependency directories, and paths that match credential patterns fall outside the supported scope.

Write protection matches names without regard to case. It covers project instructions (`AGENTS.md`, `AGENTS.<tag>.md`, `CLAUDE.md`, and `CLAUDE.local.md`) and package manifests and lockfiles (`package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, and `bun.lockb`) at any depth. The `<tag>` is one or more ASCII letters, digits, underscores, or hyphens. The `scripts/check` rule applies at the worktree root. Other manifests such as `Cargo.toml` and `pyproject.toml` are subject to the ordinary path and file checks.

<a id="local-storage"></a>

### Local persistence

Run store opens the local SQLite files in the calling process. The run directory is `~/.software-factory/v1/<workspaceKey>/`. The key is a digest of the canonical worktree root. The directory and files are private to the current user. Switching branches in the same worktree retains the records. Moving the project or switching OS users selects a different record space.

- `lock.sqlite` holds a write lock for one mutation across processes. The database connection closes and releases the lock when the operation or process ends. Saved run state remains available for queries.
- `runs.sqlite` stores recoverable run snapshots and events appended by run and revision. Stage start and settlement are saved separately. Readers can see the last saved state while a stage holds the worktree lock. If the format, version or integrity cannot be verified, writes stop and the existing records are preserved.
- Requests, plans, filenames and review evidence may contain private project details. Factory keeps full model conversations, complete patches, environment variables and raw command output out of the event table. Routine diagnostics expose only identifiers, stages, reason codes and statistics. DSH manages its own session retention.

Use `workspaceKey` from `factory status --json` or `factory doctor --json` to locate the record directory for backup. Before copying or restoring files, stop the related DSH processes, confirm that all child sessions and project checks have stopped, and create a private destination directory with mode `0700`. Back up the entire record directory, including both databases and any companion files. Restore a matching set of files under the same OS user and project path after preserving the failed state. After copying or restoring, verify that the current user owns the destination directory and its files and that their modes are `0700` and `0600`, respectively. After restoring, compare the run record with the worktree. DSH session records require a separate backup.

<a id="interfaces"></a>

## Interface design

### Main session tools

The developer describes the expected result in the main session, which calls the Factory tools below. [Host binding](#host-binding) provides session identity, the working directory, stop notifications, clarification and one-time authorization. The deployed DSH Web preset ID is `software-factory` and its display name is `Factory`.

| Tool | Parameters | Result and limits |
| --- | --- | --- |
| `factory_start` | `request` | Records a request summary and returns the run ID, revision and `product`. An unfinished run prompts a status lookup |
| `factory_status` | None | Returns specification and design versions, confirmation state, iteration, build round, task progress, last parallelism and next action. The owner can also see the specification, design and latest candidate and check the worktree after readiness |
| `factory_step` | `id`, `revision` | Only the original main session can advance. Each call handles one stage, including a whole task round or one user interaction. Clarification and confirmation require an actual host response |
| `factory_resume` | `id`, `revision` | Accepts a request for a recoverable stage only from the original main session. Worktree verification and one-time host authorization make the interrupted stage eligible for execution. The next advance executes it |
| `factory_close` | `id`, `revision` | A Factory main session in the same worktree may request closure of an unfinished run. One-time host authorization records `closed`, releases the reservation and preserves local files |

Mutating tools accept only the parameters in the table. Stable reason codes distinguish invalid input, stale revisions, busy worktrees, drift, missing capabilities and failed gates. Read the latest revision before retrying.

A clarification answer must match the pending question ID and contain either one offered choice or nonempty free text. Factory binds the original answer to the corresponding specification field. On an empty answer, dismissal or timeout, Factory keeps the pending question, draft and run revision, and stops the current advance. The user can explicitly ask to continue in the owning main session to see the question again.

### Role and host contracts

Host binding creates a separate child session for each role dispatch and supplies the material that role needs. Factory accepts results that complete normally and satisfy structural and business-rule validation. The host must also finish child session cleanup. The table lists tools available in the current [DSH integration](#dsh-host-binding).

| Role | Available operations | Submission via `structured_output` |
| --- | --- | --- |
| Product manager and architect | `factory_files`, `read` | Specification or design, with blocking questions when needed |
| Design review | `factory_files`, `read` | Evidence and findings for the five design checks |
| Implementation and repair | Product manager reads plus `write` and `edit`. Repair also has candidate diffs | A change summary. Factory uses actual writes reported by the host and the worktree state to verify the candidate |
| Iteration review | Product manager reads and `factory_diff` | A decision and concrete evidence for each criterion ID, plus outstanding findings. Factory verifies that all candidate diffs were read before computing the verdict |

`factory_files` lists permitted project files. During design review (`design_review`), the reviewer must use `read` in a fresh session to inspect each source listed in the design’s impact analysis. During iteration review (`review`), the reviewer must use `factory_diff` to read every page of the cumulative diff for each file in the candidate. Both reviewers must wait for all results and submit their findings via `structured_output` in a later response.

Children cannot call main-session controls, use a general shell, request escalation or delegate recursively. Ordinary chat text cannot serve as a role result. A zero-depth `rewind` session created by retracting a message has a new identity and cannot inherit the original session’s right to advance a run.

### Project checks

If the baseline tracks `scripts/check`, run it with `sh scripts/check`. If the file is empty or contains only whitespace and full-line comments, return `CHECK_MISSING` and refuse to start. Only when the baseline does not track that file does Factory select `npm run check` or `npm test`, in that order, from a tracked `package.json`. Refuse to start if neither is available. Pin the selected command and protect entry files. Maintainers must verify that the script actually checks project behavior.

Host binding runs the foreground check at the selected worktree root under the session’s confined write policy. It probes the sandbox before execution and verifies afterward that the receipt shows full confinement, no denial, no timeout, no abort and normal exit. The 2-minute project check stage covers the sandbox probe as well.

### Maintenance commands

See the [Factory CLI guide](operations.en.md) for how to install and remove the DSH Web preset, set role models, check prerequisites, and query local run records.

<a id="risks"></a>

## Risks and mitigations

### Risks and protection boundaries

The table identifies conditions Factory verifies, confinement the host provides, and prerequisites the maintainer needs to meet. See [Quality and testing](quality-and-testing.en.md) for coverage and the [user guide](guide/README.en.md#recovery) for handling interruptions.

| Risk | Control and residual limits |
| --- | --- |
| Duplicate preset, configuration override or version mismatch | Check the DSH version, composed configuration and link ownership before installation. Preserve user configuration on conflict. Static checks cannot establish runtime activation. Exercise the real Web registry and sessions separately |
| Role escalation, plugin reload or reopened child | Restrict tools by preset scope, parent and child identity and an active binding. Deny unknown children, escalation and out-of-bounds paths. Never transfer permissions from a call still being cleaned up. Other in-process plugins remain trusted |
| A local executor ignores sandbox parameters | Check executor capability and probe confinement with a harmless command before running project scripts. Verify the sandbox receipt again afterward. Missing or partial enforcement blocks the run. File write restrictions do not isolate the network or hide credentials and readable files. Run only trusted projects |
| Concurrent user or process edits | The worktree lock coordinates mutations by Factory. Factory compares file state at its observation points and reconciles changes during a stage against host write records. Editors and other processes can still change local files. An edit reverted between two observations may go undetected |
| Evidence for an earlier candidate is used for new changes | Factory ties check and review results to their candidates. It reports ready only after the current candidate passes both its check and independent review. A later `factory status` query can verify whether the files still match the ready candidate. Historical evidence remains with its original candidate. See [Worktree and candidate consistency](#worktree-evidence) |
| Crash, full disk or damaged records | Save the stage start and outcome separately. A committed start identifies an unfinished stage if saving the outcome fails. Writing stops if record integrity cannot be verified. Follow [Local persistence](#local-storage) when backing up or restoring record files |
| Wrong review or weak tests | Require the reviewer to read diffs and justify each criterion. Factory can enforce only mechanically verifiable conditions. Independent sessions may use the same model and tests may miss behavior. Maintainers still need to inspect high-risk changes |
| Log exposure and storage growth | Routine CLI queries expose run summaries, stage events and aggregate metrics. Factory limits input and result size. Local records holding requests and review evidence are isolated by OS user. The host manages session retention. History accumulates locally as runs proceed. Treat backups and historical records as private project data |

<a id="orca-run"></a>

### Refactoring scope

Migration starts from `software-factory@223a44ba2d5940697844ca72edc350cfc70d3e0b`. The first release switches directly to the new runtime contract without a compatibility layer for earlier versions. New runs ignore old tickets, configuration, roles and generated artifacts. Maintainers should stop old processes, back up their data separately and remove previously installed presets. Installation will not take over or delete other packages.

| Baseline implementation | Target owner and treatment |
| --- | --- |
| Multiple runners, Orca groups, role presets and command-line dispatch | A common Host binding connects host capabilities. DSH Web is the current integration. The five roles execute in separate child sessions and share one Factory preset |
| Queues, pipelines, remote issues, distributed workers, automatic merging and approval backends | Run service handles advance requests per local worktree and uses one-time host authorization to resume or close a run. This repository’s own PR rules apply independently |
| Legacy specifications, acceptance, candidate commits and worktree allocation | Workflow rules validate the specification and evidence and decide stage transitions. Run store preserves the records. Git workspace observes the existing worktree selected by the user, and local candidate changes go to the project maintainer for review |
| Ticket storage, Web dashboards, metrics server and CLI | Run store keeps local events. DSH provides interaction and the CLI provides operational queries. Repository checks, documentation checks and packaging run in development |

### Limitations and pending review

This version does not guarantee cross-machine locking, migration of old sessions, compatibility with other DSH versions or continued execution after host exit. Verify sandbox availability on each deployment platform. A scripted model can exercise the workflow contract. Real-model decomposition, defect detection and continued tool use need separate evaluation on representative projects.
