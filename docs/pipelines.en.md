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

This repository lists the CLI entry point and selected planning and development files in the shared configuration `.factory/config.json` under `merge.humanPaths`. The factory can open PRs for those changes. Delivery requires an independent reviewer's approval of the current commit. Approvals from the author or delivery account and approvals on older commits do not count. The adapters directory, scheduler, merge policy, and approval modules remain protected. This repository allows 90 minutes per worker invocation. Other projects retain their defaults.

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

This example selects the team and capability configured above. Priority runs from `P0` to `P3` and defaults to `P2`. List dependencies by Issue number in the same repository, such as `#12, #19`. Issues published by the demand line contain only the product specification: user stories, scenarios and features, with each scenario listing its own acceptance criteria next to it. Hand-created and older-format Issues can be admitted too; their old task list is only reference input for the Technical Planner, not a plan. Missing goal, scope or acceptance blocks admission and lists each missing item.

**Have an operator mark the final revision ready.** Only accounts listed in `operators` may grant `factory:ready`. If the title, body, or routing changes, remove the label, review the revision, and reapply it. A visible label alone does not establish a current grant. After the Issue body changes, the old ready grant is invalid and must be granted again.

**The development line first produces an independent Technical Plan.** Once a ready codable Issue is claimed, the Technical Planner builds the plan from the product specification (version, digest, feature and acceptance identifiers, and the Issue revision): each task states its goal, dependencies, local acceptance and an executable verification path, and links acceptance identifiers or states a technical support reason, allowing many-to-many tracing. Before build, a deterministic machine gate checks that references exist, every requirement acceptance is covered, each task has a verifiable path, and dependencies form no cycle; it reads only structure and never uses model opinions or scores. A failed gate reruns the plan with the errors and never sends the request back to the demand side. The plan is stored in factory state and with the candidate delivery record, never written back to the Issue body, so it does not invalidate the ready grant.

**Research never enters development.** A `research` Issue carries its own type marker and label; even when marked ready it is not claimed by the development line and produces no Technical Plan, automatic coding, review or merge. A person reviews the evidence, records the conclusion (which may be negative) and closes it; a linked development request may be filed separately.

| Mode | Action | What to check |
|---|---|---|
| Inspect eligibility | Run `factory scan` to refresh local records while no scheduler is running | Inspect the snapshot with `factory pipeline status` and read any authorization errors |
| Run one batch | `factory development run` scans and runs one batch and can write to the remote | Check the assigned team, commit, and request number |
| Keep developing | `factory start` scans and schedules continuously | Check status in another terminal. Planning runs separately |

<a id="deliver"></a>

## Why dependencies can still wait after a merge

Review branch protection before enabling delivery writes. Commit `delivery.autoMerge` set to `true` at the top level. The running service then polls delivery. **`factory delivery scan` performs a delivery pass** and may write to the remote.

1. **Authorization and checks.** An operator must grant `factory:merge`, including for requests created by people. The factory checks the candidate commit, base, protections, continuous integration (CI), and platform approvals. It prefers the native merge queue and can process serially where supported.
2. **Risk review.** Set `pipelines.delivery.escalation` to `none`, `decision`, or `agent`. The decision service uses `approval` and escalates at or above the threshold. Timeouts and invalid responses also require human review. Results can be reused for the same candidate, base, and policy. Advice can only add review requirements.
3. **CI repair.** Automatic repair requires a registered factory branch, failed CI, merge authorization, and `factory:repair`. Checks, review, and remote revision verification precede a push. Manual requests, conflicts, authorization changes, or exhausted budgets stop automatic repair.
4. **Base synchronization.** For `awaiting-base`, run `git pull --ff-only` on the scheduler’s base branch and wait for another delivery scan. The linked job becomes `done` only after the base contains the merge commit and the Issue is synchronized. Its dependents can then be claimed.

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

When an Issue has both `factory:ready` and `factory:blocked`, inspect the latest attempt. The board's ticket details identify protected path violations and build timeouts while hiding paths and raw errors. Run `factory status` on the worker to identify the attempt, then inspect the retained worktree. Ask a maintainer to handle changes that require editing files in `protectedPaths`. After a timeout, confirm the original process has exited.

Stop the scheduler before manual recovery. Only jobs in `quarantined` or `candidate` accept `factory pipeline retry <key> <fence>` or `factory pipeline cancel <key> <fence>` for the current assignment. Retry requires valid authorization and no attached PR. Reconcile uncertain remote writes before submitting again.

<a id="workers"></a>

## Multiple machines and recovery

Run one scheduler per project. Have all workers connect to it. Separate schedulers cannot coordinate competing claims on the same pool. `control.db` tracks leases, heartbeats, fencing and candidates. Back up the durable directory shown by `factory storage status` and stop the old instance before failover. There is no cross-scheduler lock.

Run `factory start --scheduler --roster /private/workers.json`. Each object in the roster array has `id`, `token` and `teams`. Use the project team format and a unique, long random token. A loopback client runs `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`. Use absolute paths outside the repository and `0600` permissions for roster, token and private key. For remote hosts configure `--host`, `--cert` and `--key` and connect over HTTPS.

Use trusted machines and code. Native worktrees cannot isolate OS permissions. The scheduler reconstructs a candidate from a single-commit patch. Keep the payload below 1 MiB. Install the runner on the scheduler too, since it checks and reviews the candidate in a separate worktree before publication.

## Monitoring and verification

Use `factory context` for the index and `factory knowledge read 1 path/to/detail.md` for a scoped read from the first source. Point `OTEL_EXPORTER_OTLP_ENDPOINT` to an OTLP/HTTP receiver. `factory web` can use `FACTORY_PROMETHEUS_URL` to query stage executions over 48 hours. Convert deltas to cumulative series in the backend. Totals span projects on the same backend. Unknown usage stays absent.

Test both a working receiver and an unreachable endpoint. Telemetry helps compare duration and sample coverage and cannot authorize merges. See [retrospectives](evolution.en.md) for analysis.
