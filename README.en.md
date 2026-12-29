# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

Software Factory turns requests into reviewable changes in Git projects. Describe the change and how to verify it in a chat with your agent. The factory uses Codex, DSH, or Orca to clarify the request and implement it, runs your project tests, and assigns an independent reviewer.

Suppose an order filter drops the last day of a date range. You can ask for a test that selects one day and returns that day’s orders, then have the factory pause before merging. You can inspect the candidate commit, test results, and review together before deciding whether to accept the change.

[Get started](#getting-started) · [Your first ticket](#your-first-ticket) · [Console and monitoring](#board) · [Troubleshoot a ticket](docs/operations.en.md#continuous-operation-and-recovery)

## Getting started

If your project is set up, skip to [your first ticket](#your-first-ticket). These installation steps are for project maintainers. If you maintain Software Factory itself, this repository already uses the [three pipelines](docs/pipelines.en.md). Start there instead.

### 1. Preview the installation

You need Node.js 22.13 or later, Git, and a signed-in runner. The runner is the program that executes each role’s assignments. This example uses Codex. Work at the Git root of a trusted project, on the branch that will receive changes (the base), with a clean worktree.

```sh
npm install -g @zlink-cloudtech/software-factory
git status --short --branch
factory install codex --dry-run
```

Look for `dryRun` set to `true` and a list of proposed files under `changed`. The project files are still untouched. You can stop here to explore the installation plan.

### 2. Install and initialize your platform

Run both commands in the row for your platform, from left to right. Initialization records the current branch and runner in `.factory/config.json` and preserves existing settings.

Orca asks the owner to confirm seven bots and sync the group. DSH uses the `web` profile by default and may restart it. For an existing team or a different DSH profile, see [platform installation](docs/operations.en.md#build-and-install).

| Platform | Install roles | Initialize |
|---|---|---|
| Codex | `factory install codex` | `factory init --runner codex` |
| Orca | `factory install orca --team-name MyName --setup` | `factory init --runner orca` |
| DSH | `factory install dsh` | `factory init --runner dsh` |

## Your first ticket

- [Codex](docs/codex-guide.en.md) — Draft acceptance criteria in a project chat, then file an Issue or ask an operator to register the ticket.
- [Orca](docs/orca-guide.en.md) — Submit a request in the group, answer questions and track the ticket by ID.
- [DSH](docs/dsh-guide.en.md) — Use the Web preset to get product and technical advice, then submit one ticket.

<a id="board"></a>

## Console and monitoring dashboard

Run `factory web` and open the address printed in the terminal. The default is [127.0.0.1:4317](http://127.0.0.1:4317). The console covers all registered projects. These screenshots use `factory web --current` in an isolated sample project.

**Start with the overview.** Two of eight tickets are running. Under ①, select pending human decisions (待人工确认) or questions (待澄清) to filter tickets that need input. Open APP-128 at ② to check progress.

![Factory overview showing the production line, ticket counts, pending actions and active stages](docs/images/board-guide.png)

**Check the timeline.** The counters at ① show the first attempt with no repairs. Events appear newest first. At ②, the ticket has moved from automated checks to independent review. Press Esc to dismiss the details. Ticket management (工单管理) lets you search by ID, title, Issue, or PR.

![First attempt for APP-128, with independent review as the latest event](docs/images/ticket-guide.png)

To see where time goes, open monitoring (工厂监控) and select a stage on the separate dashboard. Compare duration, failures, and usage across two consecutive periods. Both apps are read-only. See the [runbook](docs/operations.en.md#web) for project scope, refresh settings, and external dashboards.

## Find a guide by task

| Task | Start here |
|---|---|
| Define a request and its acceptance criteria | [Specifications](docs/specification.en.md) · [Example requirement](docs/product/index.en.md) |
| Update roles, configure checks, or recover a ticket | [Runbook](docs/operations.en.md) · [Storage and backups](docs/storage.en.md) |
| Assign work from an Issue and track a PR or MR | [Three pipelines](docs/pipelines.en.md) |
| Add a platform or understand checks and integration | [Architecture](docs/architecture.en.md) · [Workflow contract](src/contract.mjs) |
| Investigate failures and update manuals and translations | [Retrospectives](docs/evolution.en.md) · [Documentation](docs/documentation.en.md) |

The workflow draws on [AI Software Factory](https://github.com/patchy631/ai-software-factory). See the [MIT license](LICENSE) and [third-party skill licenses](THIRD_PARTY.md).
