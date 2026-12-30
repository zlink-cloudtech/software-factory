<p align="center">
  <img src="src/web/factory.svg" width="360" alt="A robotic arm, conveyor belt, and inspection station in Software Factory">
</p>

# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![npm](https://img.shields.io/npm/v/%40zlink-cloudtech%2Fsoftware-factory)](https://www.npmjs.com/package/@zlink-cloudtech/software-factory)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13-43853d)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**Give Codex, Orca, or DSH a request and track it from acceptance criteria through testing, review, and merge.**

Software Factory runs on your machine as a command-line tool. Describe the problem and the outcome you expect. The factory assigns planning, implementation, review, and repair to separate roles. Before merging, you can inspect the candidate commit and its check results to see what changed, which tests passed, and what still needs manual verification.

[Quick start](#quick-start) · [Your first ticket](#your-first-ticket) · [Track progress](#track-progress) · [Architecture](docs/architecture.en.md)

## Quick start

You need Node.js 22.13 or later, npm, Git, and a signed-in runner. This example uses Codex. Work at the root of a trusted Git project on the base branch that will receive changes. Make sure it has at least one commit and a clean working tree.

### 1. Preview the installation

```sh
npm install -g @zlink-cloudtech/software-factory
factory --version
git status --short --branch
factory install codex --dry-run
```

Look for `dryRun` set to `true` and the list of proposed file changes under `changed`. Your project files are still untouched. For other runners, preview the installation with `factory install orca --dry-run` or `factory install dsh --dry-run`.

### 2. Install the roles and initialize the project

Choose the row for your runner and run the commands from left to right. First-time Orca setup requires the owner to confirm the group and bots. DSH registers the plugin with the `web` profile by default and may restart that service.

| Runner | Install roles | Initialize project |
| --- | --- | --- |
| Codex | `factory install codex` | `factory init --runner codex` |
| Orca | `factory install orca --team-name MyTeam --setup` | `factory init --runner orca` |
| DSH | `factory install dsh` | `factory init --runner dsh` |

Initialization records your current branch as `baseBranch` and preserves any existing `.factory/config.json`. Run `factory workflow` to see the roles and handoff conditions for each stage.

### 3. Check the project configuration

Check these two settings in `.factory/config.json`, then review and commit the project files created during installation and initialization.

- Set **`check`** to a command that can run in a fresh worktree. The default value `["npm", "test"]` runs `npm test`.
- New projects set **`issues.provider`** to `gh` by default, which creates GitHub Issues on `origin`. Set it to `none` for a local trial.

## Your first ticket

Suppose an order filter drops orders placed on the last day of a date range. Replace the title and acceptance criteria below with a real problem in your project. This example uses the default single queue for new projects.

```sh
factory add ORD-1 "Include the end date in order filters" \
  "Selecting one day returns no orders. Include all orders on that day, exclude the next day, and add a regression test." \
  --type bug --require-human
factory status
```

When `ORD-1` appears as `queued`, the ticket is in the queue. Development has yet to start.

> [!IMPORTANT]
> `factory run` processes all eligible tickets in the queue. It invokes runners and may create Issues and execute candidate code before human approval. The `--require-human` flag requires an operator to approve this ticket before it enters the merge queue.

```sh
factory run
```

If the specification is complete and the candidate passes its checks, this ticket pauses at `needs-human`. An operator examines the candidate commit, tests, and review findings before deciding whether to approve it. After approval, run `factory run` again. The factory retests against the latest base and, by default, fast-forwards the local base if the checks pass.

## Track progress

Run `factory web --current` and open the address printed in your terminal. The read-only console uses local port `4317` by default. Select a ticket to inspect its current stage and execution history. Press `Ctrl+C` to stop the service.

| Ticket state | Next step |
| --- | --- |
| `needs-clarification` | Run `factory spec show ORD-1` to see open questions. Answer them in order with `factory spec answer ORD-1 <questionId> "<answer>"`, then run `factory run` again |
| `needs-human` | An authorized operator reviews the current candidate. While approval is pending, `factory run` exits with a nonzero code |
| `held` or `failed` | Use `factory status` to identify the blocker or failed stage. Resolve the problem before retrying |
| `merged` | Inspect the merged commit and its check results |

This repository uses [Issue pipelines](docs/architecture.en.md#pipelines). In this mode, a planning ticket reaches `planned` when its Issue has been published. The scheduler can assign development work once an operator marks the Issue ready. Track the job with `factory pipeline status`.

## License

Software Factory is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY.md) for the sources and licenses of bundled skills.
