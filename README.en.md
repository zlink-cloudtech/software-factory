<p align="center">
  <img src="docs/images/factory.svg" width="320" alt="A robot arm moving a part to an inspection station">
</p>

# Software Factory

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![DSH Web](https://img.shields.io/badge/DSH_Web-0.3.0--rc.3-18665d)](docs/architecture.en.md#components)
[![CI](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**Make a local change, run the project check and get an independent review in DeepSeek Harness (DSH) Web.**

Describe what you need in a **Factory** session. Confirm the specification with the product manager. The architect designs a solution. After independent design review, Factory schedules work in dependency order and can run independent tasks in parallel. A run reaches `ready` only when the project check and independent review pass for the same set of changes. The changes stay in your local Git worktree for you to inspect and commit.

[Get started](#start) · [Try a change](#example) · [Check the result](#result) · [User guide](docs/guide/README.en.md)

<a id="start"></a>

## Get started

### 1. Prerequisites

- Git, npm, a directly executable `pnpm` and Node.js `^24.22.3 || >=26.13.1`.
- `@deepseek-ai/dsh@0.3.0-rc.3` installed through npm, with a model configured in DSH that supports tool calls.

> [!IMPORTANT]
> Use a trusted local Git project. Factory runs project checks with DSH’s `workspace-write` permissions, and the host must be able to fully enforce the local sandbox.

### 2. Install and preview

Run these commands from the Software Factory source root. They pack the checked-out version, install it in a dedicated directory and put that copy of `factory` first in the current terminal’s `PATH`.

```sh
node --version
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

### 3. Register the preset in DSH Web

Once the preview passes, register the preset using the same `DSH_HOME` you use to launch Web. If you see `PROFILE_CONFLICT`, inspect existing plugins using the [operations guide](docs/operations.en.md#profile).

```sh
factory install dsh
```

Restart any open DSH Web instance. Keep the installation directory in place so the preset can load its plugin. In a new terminal, set `PATH` again or use `node_modules/.bin/factory` under that directory.

<a id="example"></a>

## Try a change

Use a temporary repository to try the whole process. If you already have a trusted project, check that its dependencies are installed, it has a baseline commit and its worktree is clean, then skip to `factory doctor` in the project root.

```sh
demo="$(mktemp -d)"
cd "$demo"
git init -q
printf '%s\n' '{"name":"demo","scripts":{"test":"node --test"}}' > package.json
printf '%s\n' 'module.exports = (a, b) => a - b' > sum.js
printf '%s\n' 'require("node:assert/strict").equal(require("./sum")(2, 1), 3)' > sum.test.js
git add package.json sum.js sum.test.js
git -c user.name=Demo -c user.email=demo@example.invalid -c commit.gpgSign=false commit -qm "Add failing example"
npm test
```

The example function subtracts. At this point, `npm test` should fail with an actual value of 1 and an expected value of 3. Confirm that failure before starting the project session.

```sh
factory doctor && dsh web
```

For the sample project, the diagnostic should confirm the DSH installation, show `npm test` as the project check and report that local records are available. Open a new session for the project in DSH Web, select **Factory**, confirm that permissions are set to `workspace-write` and send the following request.

> Fix addition. Two plus one currently gives one and should give three. Keep the existing test and add a case verifying that -2 plus 1 gives -1. Run the check and get an independent review.

<a id="result"></a>

## Check the result

When the run reaches `ready`, ask the main session for the changed files, check result and evidence for each acceptance criterion. Verify the work from the same project root.

```sh
git status --short
git diff
npm test
factory status --json
```

Both addition cases should pass. When `run.stage` is `ready` and `matches` is `true`, the acceptance record corresponds to the current changes. Use `git status` to identify new files, inspect their contents separately and decide whether to commit.

Answer questions in the original session. Read the specification and select “Confirm” or type revision feedback. If the run is `blocked`, preserve the files and check [stop reasons and recovery](docs/operations.en.md#recovery).

## Learn more

- The [user guide](docs/guide/README.en.md) covers acceptance criteria, progress and handoff.
- The [operations guide](docs/operations.en.md) covers installation, removal, metrics, troubleshooting and recovery.
- The [architecture and diagrams](docs/architecture.en.md) describe the host boundary, state and evidence.
- [Quality and testing](docs/quality-and-testing.en.md) lists repeatable checks and remaining validation gaps.

## License

Available under the [MIT license](LICENSE).
