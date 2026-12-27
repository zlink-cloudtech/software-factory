# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

> With `pipelines` enabled, `factory run` stops after Issue publication. Follow [the three pipelines](docs/pipelines.en.md) for manual readiness, development and delivery. The single-queue flow below applies to projects without this setting.

A verifiable local delivery pipeline for software projects. After you submit tickets with acceptance criteria, the factory processes independent tasks in parallel, checks and reviews each candidate independently, and merges them into the current project's base branch one by one.

The factory borrows the approach of [AI Software Factory](https://github.com/patchy631/ai-software-factory). Different tickets are developed in parallel in isolated worktrees; machines check and integrate them serially according to project rules. Models only provide changes, evidence and suggestions; `PASS`, `FAIL`, `MERGE` or `HOLD` in their replies never decides a transition.

[Standard team](teams/standard.json) defines role duties, and the [workflow contract](src/contract.mjs) defines stages, permissions and default names. The engine performs Git commits, checks and local merges.

## Getting started

Prepare Node.js 22.13 or later and Git. Depending on the runner, you also need a logged-in Codex, DSH or Orca that can run in a terminal. The core CLI `factory` exists only in the factory source and in the distribution package produced by `npm pack`; `dist/<平台>` is a native plugin artifact without `src/` or `bin/` and cannot run on its own. All platforms call the shared `factory` CLI on PATH.

Install the command from npm:

```sh
npm install -g @zlink-cloudtech/software-factory
```

For source development, link the CLI in the factory repository:

```sh
npm link
```

Or pack and install; after installation `factory` and `factory build` are available:

```sh
npm pack
npm install -g ./zlink-cloudtech-software-factory-*.tgz
```

To build a native plugin separately, run in the factory repository:

```sh
factory build
factory build dsh --out my-dist
```

`factory build` builds `orca`, `codex`, `dsh` and all platforms to `dist/` in the current directory by default; you can build a single platform and change the output location with `--out`.

Switch to the root of the target project you want to modify and confirm the Git worktree is clean and on the expected base branch. Install any one platform; add `--dry-run` to preview:

```sh
factory install codex
factory install dsh
factory install orca --team-name MyName --setup
```

- `factory install dsh` registers the project package to DSH's `web` profile by default via `dsh plugin --profile web add link:<项目/.factory/tools/dsh>`. It needs the local `dsh` command, may restart the profile, and requires the `.factory/tools/dsh` directory to be kept. `--project-only` installs only the project package without calling DSH. See the [runbook](docs/operations.en.md#build-and-install) for all options.
- `factory install codex` writes seven role TOMLs under `.codex/agents/` and places the Codex native plugin directory in `.factory/tools/codex`; users enable it from the Codex plugin marketplace.
- Orca's `--setup` starts from a plain terminal. The owner confirms each new role in Orca; the factory binds seven IDs, installs skills and syncs the native group. When seven corresponding bots already exist, use `factory install orca --team-name MyName --bots --wait` instead.

Then initialize the project configuration:

```sh
factory init --runner codex
```

`--runner` accepts `codex`, `dsh` or `orca`. Set `check` in `.factory/config.json` (default `npm test`), for example `["cargo", "test"]` or `["go", "test", "./..."]`. Configure the Git commit identity and commit the configuration.

**Run only in trusted environments.** The factory may execute candidate code before human approval. Worktrees do not isolate OS permissions; configure the [check environment and protected paths](docs/operations.en.md#configuration-and-permissions) first.

The factory writes English documentation by default. To draft in Chinese with English as a translation, set `"docs": {"languages":["en","zh"],"primary":"zh"}` in `.factory/config.json` and verify [documentation languages and pairing](docs/operations.en.md#documentation-language) with `factory docs check`.

Run `factory docs init --dry-run` to preview the decision folders. Run `factory docs init` to add missing files. Before adding a page, find its [owner and readers](docs/documentation.en.md).

To run tickets in an Orca group, choose `factory init --runner orca` at initialization. First verify the seven bots and the native group of the named team with `factory bots --native` and `factory group --dry-run`. You can start from a plain terminal; roles execute and reply in their own fixed group sessions. See [native group dispatch](docs/operations.en.md#orca-run) for details.

## Refreshing roles after an upgrade

Run `factory update agents --dry-run` in the target project to preview, then run `factory update agents` to refresh all installed platforms in place. You can also update only one platform.

- `factory update agents orca --team-name MyName` checks the current binding, refreshes bot skills and managed identity files, and keeps the original IDs and group.
- `factory update agents codex` refreshes the project agents and plugin source. Add `--activate` to refresh the Codex plugin cache at the same time.
- `factory update agents dsh` updates the plugin package the link points to; DSH loads the new skills on next start.

The old form `factory update [target]` still works. See the [runbook](docs/operations.en.md#updating-the-project) for prefix validation and `--latest` behavior.

## Running a normal ticket

Product planning starts with the user problem and acceptance criteria. Technical planning turns the clarified outcome into tasks. `feat` and `doc` start with product planning. `bug` and `refactor` start with technical planning. Use `--entry product` for a bug that needs product decisions. Each round has up to five questions and the planner scans again after all answers arrive. Use `factory metrics` to compare the latest 48 hours with the preceding 48 hours.

**Before running**, check the target repository and remove private information. Once a spec passes, the engine creates an issue through `gh` by default. For a local queue set `"issues":{"provider":"none"}` in `.factory/config.json`. Choose a requirement type with `--type feat` and inspect open questions with `factory spec show T-1`. See [specification and issue settings](docs/specification.en.md).

The example below gives a normal software ticket and a README ticket; change them to your own needs:

```sh
factory add T-1 "修复空输入处理" "空输入返回明确错误并附测试。"
factory add DOC-1 "补充 README 快速开始" "在快速开始新增一段 factory web 看板说明。" --kind readme
factory add T-2 "补充回归测试" "覆盖空输入与正常输入。" --after T-1
factory run --watch
```

`--kind` accepts `software`, `skill`, `mcp` or `readme`, defaulting to `software`; it only changes acceptance evidence and role prompts, not the merge gate. See [retrospectives and evolution](docs/evolution.en.md#productivity-branches-and-document-delivery) for details.

Start the read-only board in another terminal to view progress.

```sh
factory web --port 0
```

## Merge gate and human approval

Once machine checks pass and independent review is done, the engine routes the candidate according to the `merge` rules in `.factory/config.json`. The default `risk-based` routes to a human when `humanPaths` matches or the total number of added and removed lines exceeds 400. `manual` routes everything to a human; `auto` skips routine risk routing. When line counts cannot be determined, or a ticket is added with `--require-human`, human confirmation is required in every mode. Human approval cannot bypass protected paths.

Run `factory status`, find a ticket whose `state` is `needs-human`, and copy its full `head`. Personally verify `git diff <base> <head>`, the check records and the review evidence against the [runbook](docs/operations.en.md#merge-gate-and-human-approval). Choose one of the commands below, replacing the ticket ID, the full commit and the reason, and echo the confirmation at the local terminal prompt.

```sh
factory approve T-1 --head "完整候选SHA" --reason "已核对差异与检查证据"
factory reject T-1 --head "完整候选SHA" --reason "改动范围超出需求"
```

Approval only puts the candidate into the persistent `merge-queued` queue. `factory run` or a running `factory run --watch` re-verifies on the latest base; the default `delivery.mode` is `local`, which fast-forwards only the local branch and never pushes automatically. Rejection moves the ticket to the terminal `rejected` state.

For a ticket in `needs-human`, run `factory advise T-1` to get [advice on whether to request expert review](docs/operations.en.md#approval-advice). Advice cannot replace human approval or trigger a merge.

## Delivering through pull requests

After you set `"delivery": {"mode": "pull-request"}` in `.factory/config.json` (enabled in the factory's own repository), a passing integration check does not fast-forward directly; the candidate moves to `pr-ready`. The operator runs in a terminal:

```sh
factory pr open T-1
```

The command uploads the ticket branch using GitHub `origin`, creates or reuses a PR and moves the ticket to `pr-open`. This repository enables automatic merging for low-risk tickets. The running factory requests a merge only if the base and candidate are unchanged, all required GitHub checks pass and the ticket needs no human approval. After the merge, run `git pull --ff-only` locally, then `factory pr sync T-1` to verify the PR head SHA, target branch, merge state and that the merge commit is in the local base; only then is the ticket marked `merged` and its dependencies released. Under `pull-request`, neither `auto` nor prior human approval fast-forwards directly; see the [runbook](docs/operations.en.md#delivery-methods) for dependency details and remote base restrictions.

When a batch finishes, run `factory retro` to generate a retrospective report. Add `--write` to save it to the notes directory, then open improvement tickets after manual triage.

## Documentation

- [Runbook](docs/operations.en.md): build, install, upgrade, Orca teams, merge gate and human approval, runners, check environment, knowledge bases, failure handling and recovery.
- [Architecture](docs/architecture.en.md): workflow core, platform adapters and extension points.
- [Retrospectives and evolution](docs/evolution.en.md): weekly retrospectives, skill/MCP/README delivery branches and knowledge promotion gates.
- [Product entry example](docs/product/index.en.md): example user goals and acceptance boundaries.
- [MIT License](LICENSE) and [third-party skill licenses](THIRD_PARTY.md).

## Checks and releases

GitHub Actions runs Lint and CI on pushes to `main` or on pull requests respectively. Locally run `npm run lint` and `npm run check`. When maintainers push a stable tag matching the `package.json` version (such as `v0.3.0`), Release re-checks the source, tests and packaging, and publishes the verified tarball to npmjs.
