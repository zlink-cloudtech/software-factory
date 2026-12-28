# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

Software Factory is a command-line tool for Git projects. Describe a change and how to verify it in a ticket. The factory uses Codex, DSH, or Orca to clarify the request and implement it, runs your project tests, and assigns an independent reviewer.

Suppose an order filter drops the last day of a date range. You can ask for a test that selects one day and returns that day’s orders, then have the factory pause before merging. You can inspect the candidate commit, test results, and review together before deciding whether to accept the change.

[Get started](#getting-started) · [Your first ticket](#your-first-ticket) · [Board](#board) · [Troubleshoot a ticket](docs/operations.en.md#continuous-operation-and-recovery)

## Getting started

Follow these steps to **set up your own project**. If you maintain Software Factory itself, this repository already uses the [three pipelines](docs/pipelines.en.md). Start there instead.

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

> **By default the factory creates a GitHub Issue.** After checking the specification, it uses `gh` to publish to `origin`. Verify the repository and signed-in account first. To try a local queue first, set `issues` to `{"provider":"none"}` in the new project configuration. This disables Issue sync only. The runner may still use the network.

Verify `baseBranch` and `check`. The latter defaults to `npm test`. Run the project tests locally first, then supply the command and arguments as an array such as `["go","test","./..."]`. Candidate code can run before approval. Git worktrees isolate files only. Review [check permissions and protected paths](docs/operations.en.md#configuration-and-permissions) first.

Review generated files and commit the shared files, configuration, and `.gitignore` according to project conventions. Check that `git status --short` prints nothing. In a fresh project, `factory status` should return an empty queue `[]`.

## Your first ticket

Adapt this example to a small change in your own project, keeping a testable outcome. It assumes an order list. Check for other pending tickets first because `factory run` processes the whole queue.

```sh
factory add APP-128 "Filter orders by date" \
  "Include both dates. A one-day range shows all orders that day. Clearing restores all orders." \
  --type feat --require-human
factory run
factory status
```

In a default single-queue project, `--require-human` makes this ticket wait for your decision before merging. A one-shot run exits with code 1 when it needs an answer or approval. Look up `state` for `APP-128` to decide what to do next.

| State | Next step |
|---|---|
| `needs-clarification` | Run `factory spec show APP-128`. [Answer the questions in order](docs/specification.en.md#clarify), then repeat `factory run` |
| `needs-human` | The candidate passed checks. [Review the diff and decide](docs/operations.en.md#merge-gate-and-human-approval). After approval, run `factory run` again for integration checks |
| `held` or `failed` | [Inspect this attempt](docs/operations.en.md#continuous-operation-and-recovery) and keep the original ticket ID |

In a default single-queue project, `merged` means the local base includes the change. Projects requiring pull requests first reach [`pr-ready`](docs/operations.en.md#delivery-methods). With `pipelines` enabled, planning stops at [`planned`](docs/pipelines.en.md) after publication. An operator then decides when to authorize development.

## Board

Run `factory web --port 4317` and open [127.0.0.1:4317](http://127.0.0.1:4317). Both screenshots show an isolated sample project.

**Find what needs your attention.** Two of eight tickets are running and two need input. Use the shortcuts on the right to find pending questions and human reviews.

![Read-only board showing eight storefront tickets, worker capacity and pending actions](docs/images/board.png)

**Open APP-128 to check progress.** Automated checks have finished and independent review is underway. The timeline shows when each stage ran. The board displays titles and hides ticket bodies and raw logs.

![Eight events in the first attempt for APP-128, from drafting to independent review](docs/images/ticket.png)

## Find a guide by task

| Task | Start here |
|---|---|
| Define a request and its acceptance criteria | [Specifications](docs/specification.en.md) · [Example requirement](docs/product/index.en.md) |
| Update roles, configure checks, or recover a ticket | [Runbook](docs/operations.en.md) · [Storage and backups](docs/storage.en.md) |
| Assign work from an Issue and track a PR or MR | [Three pipelines](docs/pipelines.en.md) |
| Add a platform or understand checks and integration | [Architecture](docs/architecture.en.md) · [Workflow contract](src/contract.mjs) |
| Investigate failures and update manuals and translations | [Retrospectives](docs/evolution.en.md) · [Documentation](docs/documentation.en.md) |

The workflow draws on [AI Software Factory](https://github.com/patchy631/ai-software-factory). See the [MIT license](LICENSE) and [third-party skill licenses](THIRD_PARTY.md).
