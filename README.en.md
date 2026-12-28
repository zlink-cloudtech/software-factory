# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

Software Factory turns requests into reviewable changes in Git projects. Describe the change and how to verify it in a chat with your agent. The factory uses Codex, DSH, or Orca to clarify the request and implement it, runs your project tests, and assigns an independent reviewer.

Suppose an order filter drops the last day of a date range. You can ask for a test that selects one day and returns that day’s orders, then have the factory pause before merging. You can inspect the candidate commit, test results, and review together before deciding whether to accept the change.

[Get started](#getting-started) · [Your first ticket](#your-first-ticket) · [Board](#board) · [Troubleshoot a ticket](docs/operations.en.md#continuous-operation-and-recovery)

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

### 2. Choose one platform

Choose a platform and run both commands in its row, from left to right. Installation writes role files. Initialization records the current branch and runner in `.factory/config.json` and preserves any existing configuration.

| Platform | Install roles | Initialize |
|---|---|---|
| Codex | `factory install codex` | `factory init --runner codex` |
| DSH | `factory install dsh` | `factory init --runner dsh` |
| Orca | `factory install orca --team-name MyName --setup` | `factory init --runner orca` |

DSH registers with the `web` profile and may restart it. Orca asks the owner to confirm seven bots and sync the group. If you already have a team or need another DSH profile, see [platform installation](docs/operations.en.md#build-and-install).

### 3. Check what will run and what will be published

> **The project queue creates a GitHub Issue by default.** After checking the specification, it uses `gh` to publish to `origin`. Verify the repository and signed-in account first. To try a local queue first, set `issues` to `{"provider":"none"}` in the new project configuration. This disables Issue sync only. The runner may still use the network.

Verify `baseBranch` and `check`. The latter defaults to `npm test`. Run the project tests locally first, then supply the command and arguments as an array such as `["go","test","./..."]`. Candidate code can run before approval. Git worktrees isolate files only. Review [check permissions and protected paths](docs/operations.en.md#configuration-and-permissions) first.

Review generated files and commit the shared files, configuration, and `.gitignore` according to project conventions. Check that `git status --short` prints nothing. In a fresh project, `factory status` should return an empty queue `[]`.

## Your first ticket

- [Codex](docs/codex-guide.en.md) — Draft acceptance criteria in a project chat, then file an Issue or ask an operator to register the ticket.
- [Orca](docs/orca-guide.en.md) — Submit a request in the group, answer questions and track the ticket by ID.
- [DSH](docs/dsh-guide.en.md) — Use the Web preset to get product and technical advice, then submit one ticket.

## Board

Run `factory web --port 4317` and open [127.0.0.1:4317](http://127.0.0.1:4317). Both screenshots show an isolated sample project.

**Find what needs your attention.** Two of eight tickets are running and two need input. Use the shortcuts at ① to find pending questions and human reviews. To inspect a running ticket, open APP-128 at ②.

![Read-only board showing eight storefront tickets, worker capacity and pending actions](docs/images/board-guide.png)

**Read the timeline.** The counters at ① show the first attempt with no repairs. The latest event at ② shows that automated checks have finished and independent review is underway. The board displays titles and hides ticket bodies and raw logs.

![Eight events in the first attempt for APP-128, from drafting to independent review](docs/images/ticket-guide.png)

## Find a guide by task

| Task | Start here |
|---|---|
| Define a request and its acceptance criteria | [Specifications](docs/specification.en.md) · [Example requirement](docs/product/index.en.md) |
| Update roles, configure checks, or recover a ticket | [Runbook](docs/operations.en.md) · [Storage and backups](docs/storage.en.md) |
| Assign work from an Issue and track a PR or MR | [Three pipelines](docs/pipelines.en.md) |
| Add a platform or understand checks and integration | [Architecture](docs/architecture.en.md) · [Workflow contract](src/contract.mjs) |
| Investigate failures and update manuals and translations | [Retrospectives](docs/evolution.en.md) · [Documentation](docs/documentation.en.md) |

The workflow draws on [AI Software Factory](https://github.com/patchy631/ai-software-factory). See the [MIT license](LICENSE) and [third-party skill licenses](THIRD_PARTY.md).
