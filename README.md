# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

软件工厂在 Git 项目里把需求变成可评审的改动。你可以在熟悉的智能体会话里说明想改变什么、如何验证结果。工厂调用 Codex、DSH 或 Orca 澄清需求、实现改动。它会运行项目测试，并安排另一个岗位独立评审。

比如，订单筛选漏掉了结束日。你可以要求“只选一天时也能查到当天的订单”，并让工厂在合并前停下来。拿到候选提交后，你可以对照测试结果和评审记录，决定是否接受这次修改。

[首次接入](#首次接入) · [第一张工单](#第一张工单) · [控制台与监控](#看板) · [工单停住了](docs/operations.md#持续运行与恢复)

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

### 2. 安装并初始化所选平台

选择你使用的平台，从左到右执行对应行的两条命令。初始化会把当前分支和运行器记入 `.factory/config.json`，保留已有配置。

Orca 需要机主确认七个机器人并同步群。DSH 默认注册到 `web`，可能重启该配置。已有团队或需要指定 DSH 配置时，先查[平台安装说明](docs/operations.md#构建与安装)。

| 平台 | 安装岗位 | 初始化 |
|---|---|---|
| Codex | `factory install codex` | `factory init --runner codex` |
| Orca | `factory install orca --team-name MyName --setup` | `factory init --runner orca` |
| DSH | `factory install dsh` | `factory init --runner dsh` |

## 第一张工单

- [Codex](docs/codex-guide.md) · 在项目会话里和协调员写好验收标准，提交 Issue 或交给操作员登记。
- [Orca](docs/orca-guide.md) · 在群里直接提需求、回答问题，凭工单号查进度。
- [DSH](docs/dsh-guide.md) · 在 Web 会话中让产品和技术岗位分别检查需求，汇总成一张工单。

<a id="看板"></a>

## 控制台与监控看板

运行 `factory web`，打开终端打印的地址，默认是 [127.0.0.1:4317](http://127.0.0.1:4317)。控制台汇总已登记的项目。下图在隔离的示例项目中用 `factory web --current` 打开。

**先看总览。** 八张工单中有两张正在执行。点 ① 中的“待人工确认”或“待澄清”即可筛出需要处理的工单。点 ② 的 APP-128 查看进度。

![软件工厂总览显示生产线、工单数量、待处理事项和正在执行的阶段](docs/images/board-guide.png)

**核对执行记录。** ① 表示首次执行，还没有修复过。最新事件排在最上方，② 表示自动检查后进入了独立评审。按 Esc 关闭详情。在“工单管理”中可以搜索编号、标题、Issue 或 PR。

![APP-128 的首次执行记录，最新事件是独立评审](docs/images/ticket-guide.png)

想知道哪个阶段最耗时？点“工厂监控”，在独立看板上选中一个阶段，对比前后两期的耗时、失败次数和用量。控制台和看板均为只读。[运行手册](docs/operations.md#web)介绍了项目范围、刷新和外部看板配置。

## 按任务查手册

| 你想做什么 | 从哪里开始 |
|---|---|
| 把需求写清楚，确定验收标准 | [规格工单](docs/specification.md) · [产品需求示例](docs/product/index.md) |
| 升级岗位、配置检查或恢复工单 | [运行手册](docs/operations.md) · [存储与备份](docs/storage.md) |
| 从 Issue 分派任务，跟踪 PR 或 MR | [三条生产线](docs/pipelines.md) |
| 接入新平台，理解检查和集成 | [架构说明](docs/architecture.md) · [流程契约](src/contract.mjs) |
| 分析失败，更新手册和译文 | [复盘与演进](docs/evolution.md) · [文档维护](docs/documentation.md) |

工厂借鉴了 [AI Software Factory](https://github.com/patchy631/ai-software-factory) 的流程设计。项目采用 [MIT 许可证](LICENSE)，引入的技能见[第三方许可](THIRD_PARTY.md)。
