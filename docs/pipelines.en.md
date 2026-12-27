# Three pipelines and delivery boundaries

<a href="pipelines.md">简体中文</a> · <a href="pipelines.en.md">English</a>

Planning, development and delivery operate independently. Observability spans all three. For entry points see the [runbook](operations.en.md#build-and-install), for current modules see [architecture](architecture.en.md#workflow-core), and for the specification workflow see [specification ticket operations](specification.en.md).

## Pipelines and external handoff pools

| Pipeline | Responsibility | External handoff pool |
|---|---|---|
| Planning | Product and technical planners map goals to verifiable requirements | Publish an Issue through `gh` or `glab` |
| Development | One authorized Issue goes to one team for implementation and independent inspection | Submit one PR or MR by default |
| Delivery | Check risk, approvals, CI and the current base, then confirm the remote result | A PR or MR targets one branch |

The factory has **no built-in requirements management**: people may also create Issues in `gh`/`glab`. Only an authorized person may mark `factory:ready`, and the mark becomes invalid when the Issue revision changes. Priorities use P0–P3, and dependencies must be complete or merged. One Issue maps to one task; Technical Planner may split subtasks freely; delivery defaults to a unified PR. System handoffs occur only through the Issue and PR external pools.

## Planning and knowledge

- Product and technical planners divide the work: one draft, at most 5 clarification items per round, and after all are answered scanning continues until no new items remain; after clarification the independent `tech` phase outputs only tasks and the acceptance mapping.
- Structural problems go to the independent `spec-fix` for revision; the Inspector `spec-check` provides verbatim excerpts for each item, and an Issue is created only after the machine gate passes. Gate checks, issue creation, and blocking on failure remain unchanged.
- Product and technical knowledge bases use L0–L2 progressive disclosure: L0 is the cross-system overview, L1 subsystem boundaries, and L2 implementation details; teams may reuse verified conclusions in the project knowledge base but cannot assume automatic mastery of history.

## Iteration plan and acceptance

1. **Planning** — stop at Issue publication. Check manual grants, revisions and priority on both hosts. An unapproved Issue must never start a build.
2. **Scheduling** — compete for the same task, expire a lease, restart the scheduler and reject stale results. Verify team capacity and dependencies.
3. **Development** — validate native worker execution against a pinned base. Recheck evidence on a separate checkout before publication.
4. **Delivery** — exercise human and factory PRs, revoked labels, decision escalation, native approval and ambiguous writes. Confirm a merge before releasing dependencies.
5. **Observability** — test export with a local receiver and an unavailable endpoint. Review knowledge access, stage cost and missing samples every two days.

## Execution and delivery pipelines

- The engine performs centralized scheduling; Workers pull by capability and capacity, maintain heartbeats, leases, generations, and reconciliation, use native platform `worktree`, and dispatch through native team groups.
- Delivery uses independent polling; the `factory:merge` and `factory:repair` labels are handled separately, and manual PRs may be adopted. Risk rules take precedence over model suggestions.
- Decision or Agent advice is independent and optional and may only escalate risk, never downgrade or release; service failures go to a human. Approval binds the candidate SHA, and mandatory conditions (checks, base, and protection rules) must all be satisfied before entering the merge queue.
- Native platform merge queues take priority; failures are classified and recovered; after merge the result is verified and dependencies are released.

## Observability

- OTel supports metrics, traces, and logs; OTLP transport and query are separated. Telemetry is for observability only and **cannot decide the gate**.
- Roles, workflow, knowledge base, and tooling are continuously reviewed, with conclusions recorded in their owning pages; deployment addresses, credentials, and unverified switches are excluded.

## Enable a project

This repository opts into three pipelines. In other projects, commit the fields below in `.factory/config.json` alongside the base branch, checks and protected paths. Replace the repository and operator login. For GitLab set both provider fields to `glab`. The project team is the default. Set `pipelines.teams` for multiple teams.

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

Run from the base branch of a dedicated, trusted clone. Commit policy and point both `origin` URLs at the matching github.com or gitlab.com repository. Read-only status uses local snapshots. Writes recheck configuration. Stop, synchronize clones and restart on policy changes. The factory leaves local branches intact. Fast-forward them when the remote base advances.

1. `factory planning run` or `factory run` stops at `planned` after Issue creation. Projects without `pipelines` retain their existing flow. Manual Issues also need a title, goal, scope and acceptance criteria. Example body follows.

~~~text
Type: feat
Goal: Help operators locate a blocked delivery
Scope: Show the gate name on the dashboard
Acceptance: A blocked row shows the gate name without revealing ticket text
Priority: P1
Team: web
Capabilities: js
Depends on: none
~~~

2. Provision `factory:ready`, `factory:in-progress`, `factory:in-review`, `factory:blocked`, `factory:merged`, `factory:merge` and `factory:repair`. An operator adds the ready label after final edits. Remove and reapply it after changes. Priority defaults to `P2`. List dependencies as `#12, #19`. `factory scan` refreshes local observations. `factory pipeline status` shows assignments, fencing values and holds.

3. `factory development run` processes a batch and can open PRs and write labels. `factory start` continuously scans and develops. Run intake separately with `factory planning run --watch`. To enable delivery writes, review branch protection and commit `delivery.autoMerge` as `true`. The daemon then polls delivery. `factory delivery scan` can also advance delivery once.

   Tip: before starting the scheduler, confirm the dedicated clone is on a clean base branch and run `git pull --ff-only` in that clone; if it cannot fast-forward, stop and compare local and remote differences — do not force-reset or discard local changes.

## Multiple machines and recovery

Run one scheduler per project. Have all workers connect to it. Separate schedulers cannot coordinate competing claims on the same pool. `control.db` tracks leases, heartbeats, fencing and candidates. Back up the durable directory shown by `factory storage status` and stop the old instance before failover. There is no cross-scheduler lock.

Run `factory start --scheduler --roster /private/workers.json`. Each object in the roster array has `id`, `token` and `teams`. Use the project team format and a unique, long random token. A loopback client runs `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`. Use absolute paths outside the repository and `0600` permissions for roster, token and private key. For remote hosts configure `--host`, `--cert` and `--key` and connect over HTTPS.

Use trusted machines and code. Native worktrees provide no security sandbox. The scheduler reconstructs one commit from a payload under 1 MiB. It repeats checks and review in separate worktrees before publication, so install the corresponding agent on the scheduler too. For an expired lease or failed verification inspect worktrees, PRs and commits first. Stop the scheduler and use `factory pipeline retry <key> <fence>` or `factory pipeline cancel <key> <fence>`. Direct retry is denied after PR attachment.

## Delivery and monitoring operations

Manual PRs need an operator to apply the merge label too. Set `pipelines.delivery.escalation` to `none`, `decision` or `agent`. Decision uses project `approval` without an approval agent. Scores at or above the threshold, timeouts and invalid responses require a human. Results are reused for the same candidate, base and policy. Native approval rules remain mandatory. Where supported, serial processing substitutes for a missing native queue. Reconcile uncertain writes first.

Only registered factory branches with both merge and repair grants qualify for automatic repair after CI failure. Checks, review and remote version verification precede every repair push. Manual PRs, conflicts, changed authorization and exhausted budgets stop automatic repair.

Use `factory context` for the index and `factory knowledge read 1 path/to/detail.md` for a scoped read from the first source. Point `OTEL_EXPORTER_OTLP_ENDPOINT` to an OTLP/HTTP receiver. `factory web` can use `FACTORY_PROMETHEUS_URL` to query stage executions over 48 hours. Convert deltas to cumulative series in the backend. Totals span projects on the same backend. Unknown usage stays absent.
