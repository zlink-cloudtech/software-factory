# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

软件工厂在 Git 项目里把需求变成可评审的改动。你可以在熟悉的智能体会话里说明想改变什么、如何验证结果。工厂调用 Codex、DSH 或 Orca 澄清需求、实现改动。它会运行项目测试，并安排另一个岗位独立评审。

比如，订单筛选漏掉了结束日。你可以要求“只选一天时也能查到当天的订单”，并让工厂在合并前停下来。拿到候选提交后，你可以对照测试结果和评审记录，决定是否接受这次修改。

[首次接入](#首次接入) · [第一张工单](#第一张工单) · [看板](#看板) · [工单停住了](docs/operations.md#持续运行与恢复)

## 首次接入

项目已接入工厂，可以直接从[第一张工单](#第一张工单)开始。以下安装步骤供项目维护者使用。如果你在维护软件工厂本身，本仓库已配置[三条生产线](docs/pipelines.md)，可直接查看对应的操作流程。

### 1. 预览安装

准备 Node.js 22.13 或更高版本、Git 和一个已登录的运行器。运行器就是实际执行岗位任务的程序。下面以 Codex 为例。在可信项目的 Git 根目录执行，先确认当前分支是准备接收改动的分支（基线），且工作树干净。

```sh
npm install -g @zlink-cloudtech/software-factory
git status --short --branch
factory install codex --dry-run
```

预览结果中，`dryRun` 应为 `true`，`changed` 列出计划写入的文件。此时项目文件还没改变。如果只想先看看工厂会安装什么，可以到这里停下。

### 2. 选择一个平台

选定平台后，从左到右执行对应行的两条命令。安装写入岗位文件，初始化把当前分支和运行器记入 `.factory/config.json`。已有配置会保留。

| 平台 | 安装岗位 | 初始化 |
|---|---|---|
| Codex | `factory install codex` | `factory init --runner codex` |
| DSH | `factory install dsh` | `factory init --runner dsh` |
| Orca | `factory install orca --team-name MyName --setup` | `factory init --runner orca` |

DSH 默认注册到 `web`，可能重启该配置。Orca 需要机主确认七个机器人并同步群。已有团队或需要指定 DSH 配置时，先查[平台安装说明](docs/operations.md#构建与安装)。

### 3. 确认会执行和发布什么

> **项目队列默认会创建 GitHub Issue。** 规格通过后，工厂会用 `gh` 向 `origin` 发布需求。请先核对目标仓库和登录账号。首次试用如果只想在本地处理工单，在新项目配置里把 `issues` 改为 `{"provider":"none"}`。这只关闭 Issue 同步，运行器仍可能使用网络。

核对 `baseBranch` 和 `check`。后者默认执行 `npm test`，请先在本机跑通项目测试，再把命令和参数写成数组，例如 `["go","test","./..."]`。候选代码在人工批准前就可能执行，Git 工作树只隔离文件。先阅读[检查环境和保护路径](docs/operations.md#配置与权限)。

审阅安装产生的文件，按项目约定提交共享文件、配置和 `.gitignore`。再次运行 `git status --short` 应没有输出。新项目的 `factory status` 应返回空队列 `[]`。

## 第一张工单

- [Codex](docs/codex-guide.md) · 在项目会话里和协调员写好验收标准，提交 Issue 或交给操作员登记。
- [Orca](docs/orca-guide.md) · 在群里直接提需求、回答问题，凭工单号查进度。
- [DSH](docs/dsh-guide.md) · 在 Web 会话中让产品和技术岗位分别检查需求，汇总成一张工单。

## 看板

运行 `factory web --port 4317`，在浏览器打开 [127.0.0.1:4317](http://127.0.0.1:4317)。下图来自隔离的示例项目。

**先看哪里需要你。** 八张工单中有两张正在执行，另有两张需要处理。在右侧 ① 筛出待澄清或待人工确认的工单。要查看正在执行的任务，点开队列里标为 ② 的 APP-128。

![只读看板显示八张订单系统工单、并发占用和待处理事项](docs/images/board-guide.png)

**在详情里读时间线。** ① 表示这是首次执行，还没有修复过。② 是最新事件，自动检查已结束，工单正在独立评审。看板显示标题，隐藏工单正文和原始日志。

![APP-128 的首次执行记录，从起草规格到独立评审共八个事件](docs/images/ticket-guide.png)

## 按任务查手册

| 你想做什么 | 从哪里开始 |
|---|---|
| 把需求写清楚，确定验收标准 | [规格工单](docs/specification.md) · [产品需求示例](docs/product/index.md) |
| 升级岗位、配置检查或恢复工单 | [运行手册](docs/operations.md) · [存储与备份](docs/storage.md) |
| 从 Issue 分派任务，跟踪 PR 或 MR | [三条生产线](docs/pipelines.md) |
| 接入新平台，理解检查和集成 | [架构说明](docs/architecture.md) · [流程契约](src/contract.mjs) |
| 分析失败，更新手册和译文 | [复盘与演进](docs/evolution.md) · [文档维护](docs/documentation.md) |

工厂借鉴了 [AI Software Factory](https://github.com/patchy631/ai-software-factory) 的流程设计。项目采用 [MIT 许可证](LICENSE)，引入的技能见[第三方许可](THIRD_PARTY.md)。
