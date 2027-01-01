<p align="center">
  <img src="docs/images/factory.svg" width="320" alt="机械臂将零件送上检测台">
</p>

# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![DSH Web](https://img.shields.io/badge/DSH_Web-0.3.0--rc.3-18665d)](docs/architecture.md#components)
[![CI](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**在 DeepSeek Harness（DSH）Web 里交付一份经过项目检查和独立评审的本地改动。**

在 **Factory** 会话里描述需求，产品经理会与你确认需求。技术架构师设计方案，经独立评审后，工厂按依赖分轮派发任务，互不干扰的任务可以并行执行。只有项目检查和独立评审都通过，且对应同一份改动，运行才会进入 `ready`。改动留在本地 Git 工作树，由你复核和提交。

[快速开始](#start) · [试做一次修改](#example) · [检查结果](#result) · [用户手册](docs/guide/README.md)

<a id="start"></a>

## 快速开始

### 1. 准备环境

- Git、npm、可直接执行的 `pnpm`，以及 Node.js `^24.22.3 || >=26.13.1`。
- 通过 npm 安装的 `@deepseek-ai/dsh@0.3.0-rc.3`，并在 DSH 中配置支持工具调用的模型。

> [!IMPORTANT]
> 请使用可信的本地 Git 项目。Factory 会以 DSH 的 `workspace-write` 权限运行项目检查，宿主须能完整执行本地沙箱约束。

### 2. 安装并预演

在软件工厂源码根目录执行。以下命令会打包当前检出的版本，将它安装到独立目录，并将这份 `factory` 放到当前终端 `PATH` 的最前面。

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

### 3. 装配 DSH Web

预演通过后，用启动 Web 时所用的同一个 `DSH_HOME` 装配预设。若报告 `PROFILE_CONFLICT`，先按[运行手册](docs/operations.md#profile)核对原有插件。

```sh
factory install dsh
```

重启已经打开的 DSH Web。请保留安装目录，预设会从这里加载插件。换终端后需重新设置 `PATH` 或直接使用该目录下的 `node_modules/.bin/factory`。

<a id="example"></a>

## 试做一次修改

用一个临时仓库体验全过程。若已有可信项目，确认依赖已就绪、已有基线提交且工作树干净后，可以直接在项目根目录运行 `factory doctor`。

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

示例里的加法函数误用了减号。此时 `npm test` 应失败，报告实际值为 1、预期值为 3。确认后继续启动项目会话。

```sh
factory doctor && dsh web
```

示例项目的诊断应显示 DSH 已装配、检查入口为 `npm test`、本地记录可用。在 DSH Web 中为该项目新建会话，选择 **Factory**，确认权限为 `workspace-write`，然后发送以下需求。

> 修好加法。现在 2 加 1 得到 1，应该得到 3。保留原有测试，再加一个用例验证 -2 加 1 得到 -1。请完成检查和独立评审。

<a id="result"></a>

## 检查结果

看到 `ready` 后，请让主会话说明改动文件、检查结果和每个验收条件的依据。在同一项目根目录核对现场。

```sh
git status --short
git diff
npm test
factory status --json
```

两条加法用例都应通过。`run.stage` 为 `ready` 且 `matches` 为 `true` 时，验收记录对应当前改动。用 `git status` 找到新增文件并单独查看内容，再决定是否提交。

在原会话回答澄清问题，核对规格并选择“确认需求”。需要调整时直接填写意见。遇到 `blocked` 时保留现场，先查[停止原因与恢复方式](docs/operations.md#recovery)。

## 深入了解

- [用户手册](docs/guide/README.md)介绍如何给出验收条件、跟进修改和交接结果。
- [运行手册](docs/operations.md)说明如何装卸、读指标、排障和恢复。
- [架构与图表](docs/architecture.md)解释宿主边界、状态和证据。
- [质量与测试](docs/quality-and-testing.md)提供可重复的验证方法和仍需实测的范围。

## 许可

本项目采用 [MIT 许可证](LICENSE)。
