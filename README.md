# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

软件工厂是一个在 Git 项目里运行的命令行工具。你写一张工单，说明想改变什么、如何验证结果。工厂调用 Codex、DSH 或 Orca 澄清需求、实现改动。它会运行项目测试，并安排另一个岗位独立评审。

比如，订单筛选漏掉了结束日。你可以要求“只选一天时也能查到当天的订单”，并让工厂在合并前停下来。拿到候选提交后，你可以对照测试结果和评审记录，决定是否接受这次修改。

[首次接入](#首次接入) · [第一张工单](#第一张工单) · [看板](#看板) · [工单停住了](docs/operations.md#持续运行与恢复)

## 首次接入

以下步骤适合**给自己的项目接入工厂**。如果你在维护软件工厂本身，本仓库已配置[三条生产线](docs/pipelines.md)，可直接查看对应的操作流程。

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

> **默认会创建 GitHub Issue。** 规格通过后，工厂会用 `gh` 向 `origin` 发布需求。请先核对目标仓库和登录账号。首次试用如果只想在本地处理工单，在新项目配置里把 `issues` 改为 `{"provider":"none"}`。这只关闭 Issue 同步，运行器仍可能使用网络。

核对 `baseBranch` 和 `check`。后者默认执行 `npm test`，请先在本机跑通项目测试，再把命令和参数写成数组，例如 `["go","test","./..."]`。候选代码在人工批准前就可能执行，Git 工作树只隔离文件。先阅读[检查环境和保护路径](docs/operations.md#配置与权限)。

审阅安装产生的文件，按项目约定提交共享文件、配置和 `.gitignore`。再次运行 `git status --short` 应没有输出。新项目的 `factory status` 应返回空队列 `[]`。

## 第一张工单

下面的例子适用于有订单列表的项目。请换成自己项目中的小改动，保留可以验证的预期结果。先确认队列里没有其他待执行的工单，`factory run` 会处理整个队列。

```sh
factory add APP-128 "Filter orders by date" \
  "Include both dates. A one-day range shows all orders that day. Clearing restores all orders." \
  --type feat --require-human
factory run
factory status
```

在默认的单队列项目中，`--require-human` 会让这张工单在合并前等你确认。单次运行等待答复或批准时会以退出码 1 结束。先找 `APP-128` 的 `state`，再决定下一步。

| 状态 | 下一步 |
|---|---|
| `needs-clarification` | 用 `factory spec show APP-128` 查看问题。[逐题回答](docs/specification.md#clarify)后，再运行 `factory run` |
| `needs-human` | 候选已通过检查。按[人工确认步骤](docs/operations.md#合并门禁与人工批准)核对差异。批准后再运行 `factory run` 做集成检查 |
| `held` 或 `failed` | 先[查本次尝试的记录](docs/operations.md#持续运行与恢复)，保留原工单号 |

默认的单队列项目显示 `merged` 时，改动已合入本地基线。要求拉取请求的项目会先到 [`pr-ready`](docs/operations.md#交付方式)。启用 `pipelines` 的项目在发布 Issue 后停在 [`planned`](docs/pipelines.md)，接下来由授权人决定何时启动开发。

## 看板

运行 `factory web --port 4317`，在浏览器打开 [127.0.0.1:4317](http://127.0.0.1:4317)。下图来自隔离的示例项目。

**先看哪里需要你。** 八张工单中有两张正在执行，另有两张需要处理。右侧入口能直接筛出待澄清和待人工确认的工单。

![只读看板显示八张订单系统工单、并发占用和待处理事项](docs/images/board.png)

**点开 APP-128 看进度。** 这张工单已完成自动检查，正在独立评审。时间线记录每个阶段的执行时间。看板显示标题，隐藏工单正文和原始日志。

![APP-128 的首次执行记录，从起草规格到独立评审共八个事件](docs/images/ticket.png)

## 按任务查手册

| 你想做什么 | 从哪里开始 |
|---|---|
| 把需求写清楚，确定验收标准 | [规格工单](docs/specification.md) · [产品需求示例](docs/product/index.md) |
| 升级岗位、配置检查或恢复工单 | [运行手册](docs/operations.md) · [存储与备份](docs/storage.md) |
| 从 Issue 分派任务，跟踪 PR 或 MR | [三条生产线](docs/pipelines.md) |
| 接入新平台，理解检查和集成 | [架构说明](docs/architecture.md) · [流程契约](src/contract.mjs) |
| 分析失败，更新手册和译文 | [复盘与演进](docs/evolution.md) · [文档维护](docs/documentation.md) |

工厂借鉴了 [AI Software Factory](https://github.com/patchy631/ai-software-factory) 的流程设计。项目采用 [MIT 许可证](LICENSE)，引入的技能见[第三方许可](THIRD_PARTY.md)。
