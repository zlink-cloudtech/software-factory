# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

Give **Codex, DSH and Orca** a problem to solve and a way to verify the result. Software Factory coordinates technical planning, parallel implementation and independent review. Each candidate must pass project checks. Work pauses when a change needs human approval.

[Get started](#getting-started) · [Explore the board](#board) · [Three pipelines](docs/pipelines.en.md) · [Runbook](docs/operations.en.md)

## Getting started

Start with Node.js 22.13+, Git and a signed-in agent. By default, the factory publishes GitHub Issues through `gh`. Check its repository access first. Work from the root of a trusted repository on a clean base branch.

```sh
npm install -g @zlink-cloudtech/software-factory
```

**Pick one row** and run the install and initialization commands in order. Existing configuration is preserved.

| Platform | Install native roles | Initialize the project |
| --- | --- | --- |
| Codex | `factory install codex` | `factory init --runner codex` |
| DSH | `factory install dsh` | `factory init --runner dsh` |
| Orca | `factory install orca --team-name MyName --setup` | `factory init --runner orca` |

Codex uses project agents and a local plugin. DSH registers a native plugin and may restart its profile. In an interactive terminal Orca guides you through confirming seven roles and syncing the `MyName Team` group. Append `--dry-run` to the install command to [preview changes](docs/operations.en.md#build-and-install).

Review `check` in `.factory/config.json`. It defaults to `npm test`. Review and commit the configuration, `.gitignore` and generated project files. Check that `git status --short` prints nothing before starting the first ticket.

> **Use a trusted environment.** Candidate code may run before approval. Native worktrees do not sandbox system access. Review [check permissions and protected paths](docs/operations.en.md#configuration-and-permissions) first.

## Your first ticket

```sh
factory add APP-128 "Filter orders by date" "Include both dates. Clearing the filter restores all orders." --type feat
factory run --watch
```

The factory drafts a specification first. If clarification is needed, run `factory spec show APP-128` in another terminal. Clarification resumes after you answer. Independent checks precede Issue creation.

- **Default projects** continue development in a single queue. Independent tickets run in parallel worktrees, then integrate serially under project rules. Check progress with `factory status`.
- **This repository** enables [three pipelines](docs/pipelines.en.md). `factory run` stops at `planned` after publishing an Issue. Once an operator applies `factory:ready`, the scheduler running `factory start` can assign development. PRs and MRs with `factory:merge` must still pass the delivery gate.

## Board

Run `factory web --port 4317` and open [127.0.0.1:4317](http://127.0.0.1:4317). Both screenshots show an isolated sample project.

**Find what needs your attention.** Two of eight tickets are running and two need input. Use the shortcuts on the right to find pending questions and human reviews.

![Read-only board showing eight storefront tickets, worker capacity and pending actions](docs/images/board.png)

**Open APP-128 to check progress.** Automated checks have finished and independent review is underway. The timeline shows when each stage ran. The board displays titles and hides ticket bodies and raw logs.

![Eight events in the first attempt for APP-128, from drafting to independent review](docs/images/ticket.png)

## Updates and further reading

After upgrading the CLI, preview changes with `factory update agents --dry-run`, then run `factory update agents` to refresh installed roles in place. To target one team, use `factory update agents orca --team-name MyName`.

- The [runbook](docs/operations.en.md) covers installation, knowledge sources, approvals and recovery.
- The [architecture](docs/architecture.en.md) and [workflow contract](src/contract.mjs) explain roles and machine gates.
- [Specifications](docs/specification.en.md) covers breakdown and clarification. [Storage](docs/storage.en.md) and [retrospectives](docs/evolution.en.md) explain how the factory retains and uses run data.

The workflow draws on [AI Software Factory](https://github.com/patchy631/ai-software-factory). See the [MIT license](LICENSE) and [third-party skill licenses](THIRD_PARTY.md).
