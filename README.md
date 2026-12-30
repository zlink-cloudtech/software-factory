<p align="center">
  <img src="src/web/factory.svg" width="360" alt="软件工厂的机械臂、传送带和检测站">
</p>

# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![npm](https://img.shields.io/npm/v/%40zlink-cloudtech%2Fsoftware-factory)](https://www.npmjs.com/package/@zlink-cloudtech/software-factory)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13-43853d)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**把一条需求交给 Codex、Orca 或 DSH，从明确验收条件到检查代码、评审和合并，全程可追踪。**

软件工厂是运行在本机的命令行工具。你写下要解决的问题和预期结果，工厂让不同岗位分别负责规划、实现、评审和修复。合并前，你可以对照候选提交和检查记录，核对改了什么、哪些测试通过了、还有哪些条件需要人工验证。

[快速开始](#快速开始) · [第一张工单](#第一张工单) · [查看进度](#查看进度) · [架构说明](docs/architecture.md)

## 快速开始

准备 Node.js 22.13 或更高版本、npm、Git 和一个已登录的运行器。以下示例使用 Codex，在你信任的 Git 项目根目录执行。切到准备接收改动的基线分支，确认已有提交且工作树干净。

### 1. 预览安装

```sh
npm install -g @zlink-cloudtech/software-factory
factory --version
git status --short --branch
factory install codex --dry-run
```

预览结果中，`dryRun` 为 `true`，`changed` 列出计划写入的文件。到这里项目文件仍保持原样。使用其他运行器时，可先执行 `factory install orca --dry-run` 或 `factory install dsh --dry-run`。

### 2. 安装岗位并初始化项目

按运行器选择一行，从左到右执行。Orca 的首次设置需要机主确认建群和机器人。DSH 默认注册到 `web` 配置，可能重启该服务。

| 运行器 | 安装岗位 | 初始化项目 |
| --- | --- | --- |
| Codex | `factory install codex` | `factory init --runner codex` |
| Orca | `factory install orca --team-name MyTeam --setup` | `factory init --runner orca` |
| DSH | `factory install dsh` | `factory init --runner dsh` |

初始化会把当前分支记为 `baseBranch`，已有的 `.factory/config.json` 会保留。运行 `factory workflow` 查看各阶段的岗位和交接条件。

### 3. 核对项目配置

在 `.factory/config.json` 中检查两项设置，再审阅并提交安装和初始化产生的项目文件。

- 将 **`check`** 设为能在新工作树中运行的项目检查命令。默认值 `["npm", "test"]` 会执行 `npm test`。
- 新项目的 **`issues.provider`** 默认为 `gh`，会在 `origin` 创建 GitHub Issue。只想在本地试用时，将它改为 `none`。

## 第一张工单

假设订单列表按日期筛选时漏掉了结束当天的订单。把下面的标题和验收条件换成你项目中的实际问题。这个示例使用新项目默认的单队列模式。

```sh
factory add ORD-1 "Include the end date in order filters" \
  "Selecting one day returns no orders. Include all orders on that day, exclude the next day, and add a regression test." \
  --type bug --require-human
factory status
```

看到 `ORD-1` 的状态为 `queued`，说明工单已入队。此时还没有启动开发。

> [!IMPORTANT]
> `factory run` 会处理队列中所有符合条件的工单。它会调用运行器，并可能在人工确认前创建 Issue 和执行候选代码。`--require-human` 要求这张工单在进入合并队列前由操作员确认。

```sh
factory run
```

如果规格完整且候选通过检查，示例工单会停在 `needs-human`。操作员核对候选提交、测试和评审记录后决定是否批准。批准后再次运行 `factory run`，工厂会在最新基线上重新测试，默认在通过后快进本地基线。

## 查看进度

运行 `factory web --current`，在浏览器打开终端打印的地址。只读控制台默认使用本机端口 `4317`。选择工单可查看当前阶段和执行记录，按 `Ctrl+C` 停止服务。

| 工单状态 | 下一步 |
| --- | --- |
| `needs-clarification` | 运行 `factory spec show ORD-1` 查看待答问题，依次用 `factory spec answer ORD-1 <questionId> "<answer>"` 答复，再运行 `factory run` |
| `needs-human` | 由授权操作员复核当前候选。等待人工确认时，`factory run` 会返回非零退出码 |
| `held` 或 `failed` | 用 `factory status` 查看阻断原因或失败阶段，排除问题后再重试 |
| `merged` | 查看合入的提交和对应的检查结果 |

本仓库使用 [Issue 流水线](docs/architecture.md#pipelines)。在这种模式下，需求工单到达 `planned` 表示 Issue 已发布。授权人标记就绪后，开发调度器才能分配任务。用 `factory pipeline status` 查看后续进度。

## 许可证

软件工厂采用 [MIT 许可证](LICENSE)。随包技能的来源和许可见[第三方说明](THIRD_PARTY.md)。
