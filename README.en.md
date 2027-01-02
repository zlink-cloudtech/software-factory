# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![CI](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@zlink-cloudtech/software-factory)](https://www.npmjs.com/package/@zlink-cloudtech/software-factory)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**Describe a change in DeepSeek Harness (DSH) Web and get a local Git change that has passed the project's checks and an independent review.**

Software Factory adds a development workflow to DSH Web through the **Factory** preset. For example, you can ask a project session to “Fix the order date filter so it includes orders placed on the final evening, and add boundary tests.” Factory confirms the expected behavior with you, plans the work, edits the code, and verifies the result with the project's existing checks and an independent review.

[How a change gets done](#example) · [Get started](#start) · [Documentation](#docs)

<a id="example"></a>

## How a change gets done

1. **Confirm the request.** Describe the goal and acceptance criteria. Factory asks clarifying questions and drafts a specification for you to confirm in DSH Web.
2. **Implement and verify.** Factory drafts a technical plan. After a separate session reviews the plan, Factory assigns implementation tasks, runs the project checks, and asks another review session to assess each acceptance criterion.
3. **Inspect and commit.** Factory reports `ready` when the project checks and independent review both pass for the same change. Inspect the local diff, check results, and review evidence, then commit through your project's usual process.

<a id="result"></a>

The result stays in the Git worktree selected when you opened the session. If Factory is blocked, it preserves existing edits and records where it stopped and why. See the [user guide](docs/guide/README.en.md) for checking status and handling blocked runs.

<a id="start"></a>

## Get started

You need Git, npm, a directly executable pnpm, and Node.js `^24.22.3 || >=26.13.1`. Install the supported DSH version and Factory, then preview and register the preset.

```sh
npm install -g @deepseek-ai/dsh@0.3.0-rc.3 @zlink-cloudtech/software-factory
factory install dsh --dry-run
factory install dsh
```

Use the same `DSH_HOME` when registering the preset and launching Web. Restart Web after registration if it is already running. Configure a model that supports tool calls. In a trusted local Git project, prepare its dependencies and check command and use a clean worktree with an existing commit. Run the following from the project root.

```sh
factory doctor && dsh web
```

Open a Web session for the project, select the **Factory** preset with `workspace-write` permissions, and describe a small change and the expected result. [Try it in a temporary repository](docs/guide/README.en.md#demo)

<a id="docs"></a>

## Documentation

- The [user guide](docs/guide/README.en.md) shows how to request a change, follow its progress, and inspect the result.
- The [Factory CLI guide](docs/operations.en.md) covers preset installation and removal, role model settings, diagnostics, and queries.
- The [architecture guide](docs/architecture.en.md) explains the responsibilities of DSH and Factory and how checks and reviews are tied to a local change.
- [Quality and testing](docs/quality-and-testing.en.md) describes repeatable verification and current coverage.

## License

This project uses the [MIT license](LICENSE).
