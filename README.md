<p align="center">
  <img src="docs/images/factory.svg" width="320" alt="机械臂将零件送上检测台">
</p>

# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![DSH Web](https://img.shields.io/badge/DSH_Web-0.3.0--rc.3-18665d)](docs/architecture.md#components)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**在 DSH Web 选择 Factory，说出需求，最后拿到一份经过检查和独立评审的本地改动。**

Factory 给 DeepSeek Harness（DSH）增加一个预设。主会话与你澄清需求，调用原生子会话拆分任务、修改代码、评审和修复。你可以随时问进度、停止工作，并决定是否提交。

[快速开始](#start) · [试做一次修改](#example) · [检查结果](#result) · [用户手册](docs/guide/README.md)

<a id="start"></a>

## 快速开始

第 0 迭代面向单机和可信的本地 Git 项目。准备 Git、npm、pnpm、Node.js `^24.22.3 || >=26.13.1` 和通过 npm 安装的 `@deepseek-ai/dsh@0.3.0-rc.3`。先在 DSH 配好支持工具调用的模型。本版使用 DSH 的 `workspace-write` 模式，项目检查需要完整的本地沙箱。

在本仓库根目录执行下面的命令。从当前源码打包可避免安装到旧版。安装到独立目录后，当前终端会优先使用这份 `factory`。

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

核对 DSH 和工厂版本，确认预演通过后再装配。若报告 `PROFILE_CONFLICT`，先按[运行手册](docs/operations.md#profile)核对原有插件。

```sh
factory install dsh
```

重启已经打开的 DSH Web。请保留安装目录，预设会从这里加载插件。换终端后需重新设置 `PATH` 或直接使用该目录下的 `node_modules/.bin/factory`。

<a id="example"></a>

## 试做一次修改

用一个临时仓库体验全过程。示例里的加法函数误用了减号，测试应先失败。已有可信项目且工作树干净时，可以直接进入项目根目录，跳到 `factory doctor`。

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

诊断应显示 DSH 已装配、项目检查入口为 `npm test`、本地记录可用。打开这个项目，选择 **Factory**，直接告诉它想改什么。

> 修好加法。现在 2 加 1 得到 1，应该得到 3。保留原有测试，再补一个负数用例。请完成检查和独立评审。

<a id="result"></a>

## 检查结果

看到 `ready` 后，请让主会话说明改动文件、检查结果和每个验收条件的依据。在同一项目根目录核对现场。

```sh
git status --short
git diff
npm test
factory status --json
```

预期加法测试通过，`run.stage` 为 `ready`，`matches` 为 `true`。用 `git status` 核对新增文件，未跟踪文件的内容需要单独查看。提交和合并由你决定。

若收到澄清问题，在原会话回答。遇到 `blocked` 时保留现场，先查[停止原因与恢复方式](docs/operations.md#recovery)。

## 深入了解

- [用户手册](docs/guide/README.md)介绍如何给出验收条件、跟进修改和交接结果。
- [运行手册](docs/operations.md)说明如何装卸、读指标、排障和恢复。
- [架构与图表](docs/architecture.md)解释宿主边界、状态和证据。
- [质量与测试](docs/quality-and-testing.md)提供可重复的验证方法和仍需实测的范围。

## 许可

本项目采用 [MIT 许可证](LICENSE)。
