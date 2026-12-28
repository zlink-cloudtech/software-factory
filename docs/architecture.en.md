# How a ticket moves through Software Factory

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

Why does a checked specification sometimes wait for development? Why run tests again after a candidate passes? Start with the project’s `pipelines` setting. Both paths share specification checks and development logic. They differ in who takes the next step and which record confirms completion.

[Workflow](#workflow-core) · [Worktrees](#isolation-and-worktrees) · [Evidence](#evidence) · [Adapters](#platform-adapters) · [Add a platform](#extending-with-a-new-platform)

## Workflow core

![Single queue tickets finish at merged. Pipelines wait for Issue authorization and finish at done after delivery.](images/workflow.en.png)

<details>
<summary>View the diagram in Chinese</summary>

![单队列与三条生产线的中文流程图](images/workflow.png)

</details>

The diagram shows successful paths. For the date filter, the product planner confirms that the end date counts and writes it as a scenario with acceptance criteria. The demand line publishes only the product specification and creates no implementation tasks; once the Issue is ready, the development line's Technical Planner produces a Technical Plan whose tasks link to feature and acceptance identifiers or state a technical support reason. An independent reviewer supplies excerpts. The engine's product-specification gate and pre-development gate decide on structure alone: a specification missing acceptance or a type requirement, or a plan missing verification paths or coverage, stops the work before coding.

| Behavior to trace | Starting module |
|---|---|
| Ticket intake | The [CLI](../bin/factory.mjs) loads settings. The [engine](../src/engine.mjs) manages dependencies, attempts, and state |
| From request to Issue | [Planning](../src/planning.mjs) retains drafts, [clarification](../src/clarification.mjs) records answers, [validation](../src/spec-schema.mjs) checks structure and evidence, and [publication](../src/issues.mjs) verifies receipts |
| Single-queue merge | [Policy](../src/merge-policy.mjs) assesses risk. The engine serializes integration. [PR handling](../src/pull-request.mjs) and [automatic merging](../src/auto-merge.mjs) verify the remote |
| Assignment of authorized Issues | [Pipelines](../src/pipelines.mjs) connect [Issue checks](../src/backlog.mjs), the [scheduler](../src/scheduler.mjs), and [workers](../src/worker.mjs). A stale assignment cannot submit results for the current one |
| Remote delivery | [Candidate verification](../src/candidate.mjs), [delivery](../src/delivery.mjs), and [repair](../src/repair.mjs) check candidate integrity, merge conditions, and repair authorization respectively |

## Stages and permissions

The [team template](../teams/standard.json) defines responsibilities. In the [workflow contract](../src/contract.mjs), `WORKFLOW` describes stage order, `permissionFor` sets role permissions, and `botMap` supplies default names. Inspect the current mapping with `factory workflow`.

- **Planning is read-only.** Even when the fixer handles `spec-fix`, it can only return a revised specification. Progress depends on [specification checks](specification.en.md) and project workflow.
- **The engine owns commits.** Only implementation roles `build` and `repair` can write the assigned worktree. Roles cannot commit or change branches. The engine verifies the branch, HEAD, and cleanliness of read-only worktrees.
- **Review and approval are separate.** The `review` role records concerns. The `approve` role can organize evidence on request and has no approval authority. Pipeline advice can only [escalate review requirements](pipelines.en.md#deliver).

## Isolation and worktrees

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

## Independent repair

Candidate `check` failure evidence is handed to `repair`. After repairs, the engine commits the changes and re-verifies in a new worktree. If it still fails after `maxRepairs` repairs, the ticket enters `held`. Repairers never self-review. Review comments must be followed up separately and do not trigger automatic re-repair.

Codex and DSH start an independent process per invocation. Orca isolates roles via different bots. The same role reuses its fixed group member session across tickets and rounds. Every dispatch must re-verify the ticket and worktree. Never assume session context is cleared.

**Recovery depends on the failure stage.** Empty implementations, empty fixes, and full reversions trigger `NO_CHANGES`. Candidate check failures can trigger repair. Integration conflicts or failed integration checks lead to `held`. Runner errors typically lead to `failed`. Consult the [runbook](operations.en.md#continuous-operation-and-recovery) before restarting. Remote CI repair requires [pipeline authorization](pipelines.en.md#deliver).

## Evidence

Run `factory storage status` and substitute the returned `dir` for `<state>`. An `attempt` identifies a run of the ticket. A `round` identifies a check within it. For example, if a candidate passes after one repair, compare `0-check.json` with `1-check.json`.

Evidence for each attempt is written to `<state>/runs/<id>/<attempt>/` as execution progresses.

- `events.jsonl` records stages. The file `workspaces.jsonl` records worktrees. Check `error.json` on exceptions.
- `<round>-<role>.json` saves the role's raw output and commit. `<round>-check.json` and `<round>-integration-check.json` save check commands, commits, results and truncated output.
- `policy.json` binds policy results to the ticket, attempt, base, candidate branch and commit, and records digests of configuration and check/review files. Human decisions are saved separately in `human.json`. The engine verifies evidence consistency. People judge content. Review conclusions or votes in old records are for historical traceability only and do not constitute current authorization.

Orca records each group dispatch's role, round, marker and available scheduling/receipt identifiers in `room.jsonl` in the same directory. Full prompts are stored in local temporary files. Group messages carry only the task summary, file reference and dispatch marker. Receipts must come from the member session of that dispatch. Association conflicts stop the flow.

## Platform adapters

The [installation guide](operations.en.md#build-and-install) describes the user-facing results. When adding a platform, distinguish plugin generation, project installation, and role execution. The plugin’s `workflow.json` describes the workflow. The shared CLI handles scheduling.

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

## Extending with a New Platform

1. Add a renderer in `src/adapters/targets.mjs` returning a list of `{ path, content, mode }`, reusing existing render functions and `ctx`. Do not copy `workflow.json`. Put native plugin descriptors and skills in `src/adapters/native.mjs`, and have `src/install.mjs` project `.factory/tools/<platform>` and platform-specific files.
2. If the new platform needs its own worktree mechanism, add a `workspaceProvider` option in `src/adapters/workspace.mjs` implementing `acquire` and `release`. Do not bypass the engine to create directories yourself.
3. If the new platform needs an independent invocation method, add a `runner` branch in `src/adapters/runners.mjs` passing role permissions and prompts. Model replies are only evidence and never control the workflow.
4. Reuse the shared `factory` CLI. Do not copy `src/` or `bin/` into `dist/<platform>`.
5. Generate artifacts with `factory build`, run `npm run check`, then preview installation in the target project with `--dry-run`.

## Approval Advice Providers

`src/approval.mjs` manages advice policy and keeps advice receipts separate from approval evidence. Advice providers operate independently of native platform providers. The factory captures keys, removes them from the environment, and redacts risk data using an allowlist. Each `POST` uses Bearer authentication, rejects redirects, times out after 10 seconds, and limits the response to 64 KiB. `src/system-one.mjs` preserves the legacy interface.

To add a provider for [approval advice](operations.en.md#approval-advice), follow these steps.

1. Create an adapter in `src/adapters/approval/` with a fixed `endpoint` and a dedicated key variable named by `keyEnv`.
2. Implement `build(model, state)` to construct the request body and `parse(json)` to validate the provider’s response and return `{ model, probability }`. Reuse `noul.mjs` for compatible formats.
3. Statically register the trusted adapter in `src/adapters/approval/registry.mjs`. Project configuration can select a registered provider but cannot supply a URL or load a script.
