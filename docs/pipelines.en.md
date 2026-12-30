# How tickets move through the three pipelines

<a href="pipelines.md">简体中文</a> · <a href="pipelines.en.md">English</a>

**Does your ticket say `planned` with no implementation underway?** In projects with `pipelines` enabled, planning ends here. Find the published Issue, check that an operator marked it ready, then see whether the scheduler assigned it. Software Factory itself uses this workflow. For projects without this setting, see the [single-queue runbook](operations.en.md).

| Identifier you have | Where to look | When this part ends |
|---|---|---|
| Local ticket such as `APP-128` | `factory spec show APP-128` | Planning publishes an Issue and records its remote number |
| Issue number | `key`, `state`, and `reason` in `factory pipeline status` | Development verifies the candidate and opens a pull request (PR) or merge request (MR) |
| PR or MR number | Remote checks, approvals, and delivery scan results | Delivery verifies the merge on the local base and marks the linked job `done` |

[Configure](#setup) · [Authorize development](#ready) · [Verify delivery](#deliver) · [Recover a job](#recovery) · [Use multiple machines](#workers)

<a id="setup"></a>

## Enable a project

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

### Developing the factory itself

Workers receive the project's path restrictions before planning, implementation, and repair. The engine still checks the actual diff. Changes matching `protectedPaths` are blocked before PR creation, even with human review.

This repository lists the CLI entry point and selected planning and development files in the shared configuration `.factory/config.json` under `merge.humanPaths`. The factory can open PRs for those changes. Delivery requires an independent reviewer's approval of the current commit. Ordinary author and delivery account approvals are excluded. The owner exception is described below. The adapters directory, scheduler, merge policy, and approval modules remain protected. This repository allows 90 minutes per worker invocation. Other projects retain their defaults.

This repository enables `pipelines.delivery.reviewEvidence`. Review records observations and gaps for each criterion on the candidate. Missing coverage, unimplemented behavior, malformed reports and medium or high severity findings require repair. Work stops when the budget runs out. Identify checks requiring a human environment explicitly. Delivery independently verifies [criterion-level acceptance records](#acceptance).

On GitHub, enable `pipelines.delivery.ownerSelfReview` explicitly to let a PR author who is both a registered operator and the personal repository owner or an active organization owner submit a Comment review under Files changed. The owner must personally check the current commit and enter only `factory:owner-approve <head>` with its 40-character ID. Only the author's latest review counts. Conversation comments, older commits and repository admin privileges alone are insufficient. GitHub approval counts, unresolved threads, protected paths and required checks still apply.

<a id="ready"></a>

## From Issue to development job

**Choose the source of the request.** Both `factory planning run` and `factory run` perform [specification checks](specification.en.md) and leave the ticket at `planned` after publication. Use `factory planning run --watch` for continuous intake. Alternatively, create an Issue directly on the platform with a title and a body like this one.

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

## Why dependencies can still wait after a merge

Review branch protection before enabling delivery writes. Commit `delivery.autoMerge` set to `true` at the top level. The running service then polls delivery. **`factory delivery scan` performs a delivery pass** and may write to the remote.

1. **Authorization and checks.** An operator must grant `factory:merge`, including for requests created by people. The factory checks the candidate commit, base, protections, continuous integration (CI), and platform approvals. Factory PRs using structured reviews also require criterion-level acceptance. Other requests use the merge queue or serial delivery according to platform capabilities.
2. **Risk review.** Set `pipelines.delivery.escalation` to `none`, `decision`, or `agent`. The decision service uses `approval` and escalates at or above the threshold. Timeouts and invalid responses also require human review. Results can be reused for the same candidate, base, and policy. Advice can only add review requirements.
3. **CI repair.** Automatic repair requires a registered factory branch, failed CI, merge authorization, and `factory:repair`. Checks, review, and remote revision verification precede a push. Manual requests, conflicts, authorization changes, or exhausted budgets stop automatic repair.
4. **Base synchronization.** For `awaiting-base`, run `git pull --ff-only` on the scheduler’s base branch and wait for another delivery scan. The linked job becomes `done` after the base contains the merge commit, applicable acceptance passes, and the Issue is synchronized. Its dependents can then be claimed.

<a id="acceptance"></a>

### Verify individual acceptance criteria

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

### Repair acceptance gaps on the original PR

For GitHub projects using structured reviews, verify that the Issue is still ready and unchanged. An operator must grant both `factory:merge` and `factory:repair` on the registered PR. Sync the trusted base on the coordinator and run `factory pipeline repair <PR> <head> <path>`. Use a private file with mode 0600 containing reproduction steps and missing acceptance criteria. Keep credentials out. Green CI is eligible. Separate repair authorization lets an existing PR missing acceptance records get a new candidate. Verify that candidate's criteria before delivery.

The repair worker integrates the base and resolves conflicts in an isolated worktree. Tests and independent review must pass before fast-forwarding the original branch. The default budget is three rounds. Set `pipelines.delivery.reviewRounds` to a value from 1 to 5. Check and review the new commit again. For a GitHub branch update the factory verifies both parents and recomputes the conflict-free merge tree locally. Rebases and extra edits are ineligible.

On local test failure the check receipt retains up to ten matching tracked test locations for the next repair attempt. It omits assertion contents and raw output. After the round budget runs out, the command returns a local `checkpoint` commit. An operator can inspect the results, update the feedback and append `--resume <SHA>` to the command. Only inspected local repairs for that PR and the same remote head qualify. The factory integrates the latest base in a fresh worktree. Uncommitted changes, test results and approvals do not carry over. Each new attempt requires fresh authorization, scope checks, tests and independent review.

### Maintainer proposals

Regular `protectedPaths` remain unchanged. An operator may append `--maintenance` to a resume command only when merged project policy `pipelines.delivery.maintenanceProposal` pins a GitHub PR, source commit, Issue, Owner and exact filenames. Select from a fixed set of publishing, remote handoff, repair and specification source files. In `teams/standard.json` only the `description` fields for `spec` and `tech` may change. The engine compares all other fields and rejects edits to prompts or other roles. Directories and wildcards are invalid. Authorization, protection and delivery rules must remain intact. Retain both grants. Stop and check if the content, branch, base or grants change.

When listed, `src/shared-skills.mjs` and `src/adapters/targets.mjs` allow only in-place edits to four specification guidance strings and appending research to the CLI type list. The engine checks the original lines, plain text format, read-only boundary and assignment format precedence. It rejects expressions, line breaks, permission changes and other generator edits. The Owner must still review the meaning and generated output.

The factory must produce the proposal. Delivery requires matching original authorization, candidate, test and independent review receipts. The designated Owner must personally review this exact commit using the self-review procedure above. Ordinary approvals, old reviews and labels cannot replace this confirmation. Platform checks and blocking feedback still apply. The current grant covers only #33. Other PRs retain all project protections.

<a id="recovery"></a>

## Troubleshoot development jobs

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

## Multiple machines and recovery

Run one scheduler per project. Have all workers connect to it. Separate schedulers cannot coordinate competing claims on the same pool. `control.db` tracks leases, heartbeats, fencing and candidates. Back up the durable directory shown by `factory storage status` and stop the old instance before failover. There is no cross-scheduler lock.

Run `factory start --scheduler --roster /private/workers.json`. Each object in the roster array has `id`, `token` and `teams`. Use the project team format and a unique, long random token. A loopback client runs `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`. Use absolute paths outside the repository and `0600` permissions for roster, token and private key. For remote hosts configure `--host`, `--cert` and `--key` and connect over HTTPS.

Use trusted machines and code. Native worktrees cannot isolate OS permissions. The scheduler reconstructs a candidate from a single-commit patch. Keep the payload below 1 MiB. Install the runner on the scheduler too, since it checks and reviews the candidate in a separate worktree before publication.

## Monitoring and verification

Use `factory context` for the index and `factory knowledge read 1 path/to/detail.md` for a scoped read from the first source. Point `OTEL_EXPORTER_OTLP_ENDPOINT` to an OTLP/HTTP receiver. Set `FACTORY_PROMETHEUS_URL` for `factory web` to also show stage execution totals from the past 48 hours in the [monitoring dashboard](operations.en.md#web). Convert deltas to cumulative series in the backend. Totals span projects on the same backend. Unknown usage stays absent.

Test both a working receiver and an unreachable endpoint. Telemetry helps compare duration and sample coverage and cannot authorize merges. See [retrospectives](evolution.en.md) for analysis.
