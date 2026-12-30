<p align="center">
  <img src="docs/images/factory.svg" width="320" alt="A robot arm moving a part to an inspection station">
</p>

# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![DSH Web](https://img.shields.io/badge/DSH_Web-0.3.0--rc.3-18665d)](docs/architecture.en.md#components)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**Select Factory in DSH Web, describe the change and get a local diff backed by a project check and an independent review.**

Factory adds one preset to DeepSeek Harness (DSH). The main session clarifies the request with you and uses native child sessions for planning, implementation, review and repair. You can check progress, stop the work and decide whether to commit.

[Get started](#start) · [Try a change](#example) · [Check the result](#result) · [User guide](docs/guide/README.en.md)

<a id="start"></a>

## Get started

Iteration 0 targets a single machine and a trusted local Git project. Have Git, npm, pnpm, Node.js `^24.22.3 || >=26.13.1` and the npm installation of `@deepseek-ai/dsh@0.3.0-rc.3` available. Configure a model that supports tool calls in DSH. This version uses DSH’s `workspace-write` mode and requires full local sandbox enforcement for project checks.

Run these commands from this repository’s root. Building from the current source avoids installing an older release. This copy of `factory` takes precedence in the current terminal.

```sh
dsh --version
pnpm --version
prefix="$HOME/.local/share/software-factory/mvp"
mkdir -p "$prefix"
archive="$(npm pack --silent --ignore-scripts --pack-destination "$prefix")"
npm install --offline --prefix "$prefix" --ignore-scripts --no-audit --no-fund "$prefix/$archive"
export PATH="$prefix/node_modules/.bin:$PATH"
factory --version
factory install dsh --dry-run
```

Check both versions and the preview before installing. If you see `PROFILE_CONFLICT`, inspect existing plugins using the [operations guide](docs/operations.en.md#profile).

```sh
factory install dsh
```

Restart any open DSH Web instance. Keep the installation directory in place so the preset can load its plugin. In a new terminal, set `PATH` again or use `node_modules/.bin/factory` under that directory.

<a id="example"></a>

## Try a change

Use a temporary repository to try the whole process. The addition function uses a minus sign, so the test should initially fail. If you have a trusted project with a clean worktree, you can go to its root and skip to `factory doctor`.

```sh
demo="$(mktemp -d)"
cd "$demo"
git init -q
printf '%s\n' '{"name":"demo","scripts":{"test":"node --test"}}' > package.json
printf '%s\n' 'module.exports = (a, b) => a - b' > sum.js
printf '%s\n' 'require("node:assert/strict").equal(require("./sum")(2, 1), 3)' > sum.test.js
git add package.json sum.js sum.test.js
git -c user.name=Demo -c user.email=demo@example.invalid -c commit.gpgSign=false commit -qm "Add failing example"
```

```sh
factory doctor
dsh web
```

The diagnostic should confirm the DSH installation, show `npm test` as the project check and report that local records are available. Open the project, select **Factory** and describe the change.

> Fix addition. Two plus one gives one and should give three. Keep the existing test and add a case with a negative operand. Run the check and get an independent review.

<a id="result"></a>

## Check the result

When the run reaches `ready`, ask the main session for the changed files, check result and evidence for each acceptance criterion. Verify the work from the same project root.

```sh
git status --short
git diff
npm test
factory status --json
```

The tests should pass, `run.stage` should be `ready` and `matches` should be `true`. Use `git status` to identify new files and inspect untracked contents separately. You decide whether to commit and merge.

Answer clarification questions in the original session. If the run is `blocked`, preserve the files and check [stop reasons and recovery](docs/operations.en.md#recovery).

## Learn more

- The [user guide](docs/guide/README.en.md) covers acceptance criteria, progress and handoff.
- The [operations guide](docs/operations.en.md) covers installation, removal, metrics, troubleshooting and recovery.
- The [architecture and diagrams](docs/architecture.en.md) describe the host boundary, state and evidence.
- [Quality and testing](docs/quality-and-testing.en.md) lists repeatable checks and remaining validation gaps.

## License

Available under the [MIT license](LICENSE).
