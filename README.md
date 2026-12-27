# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

让 **Codex、DSH 和 Orca** 分工交付软件。你写下要解决的问题和验收条件，工厂安排技术拆解、并行开发和独立评审。每个候选版本都要通过项目检查，遇到需要人工确认的变更就停下来。

[快速开始](#首次接入) · [查看看板](#看板) · [三条生产线](docs/pipelines.md) · [运行手册](docs/operations.md)

## 首次接入

准备 Node.js 22.13+、Git 和已登录的 Agent。默认通过 `gh` 发布 GitHub Issue，先确认它可以访问目标仓库。进入可信项目的 Git 根目录，切到基线分支，确认工作树干净。

```sh
npm install -g @zlink-cloudtech/software-factory
```

**任选一行**，从左到右执行安装和初始化。已有项目配置会保留。

| 平台 | 安装原生岗位 | 初始化项目 |
| --- | --- | --- |
| Codex | `factory install codex` | `factory init --runner codex` |
| DSH | `factory install dsh` | `factory init --runner dsh` |
| Orca | `factory install orca --team-name MyName --setup` | `factory init --runner orca` |

Codex 使用项目 Agent 和本地插件。DSH 注册原生插件，可能重启当前配置。Orca 在交互终端引导你确认七个岗位，并同步到 `MyName Team` 群。安装前可加 `--dry-run` [预览变更](docs/operations.md#构建与安装)。

在 `.factory/config.json` 中核对 `check`，默认执行 `npm test`。核对并提交配置、`.gitignore` 和安装生成的项目文件。确认 `git status --short` 没有输出，再启动第一张工单。

> **只在可信环境运行。** 工厂可能在人工批准前执行候选代码。原生工作树不隔离系统权限，请先核对[检查环境和保护路径](docs/operations.md#配置与权限)。

## 第一张工单

```sh
factory add APP-128 "Filter orders by date" "Include both dates. Clearing the filter restores all orders." --type feat
factory run --watch
```

工厂先起草规格。有待答问题时，在另一终端运行 `factory spec show APP-128`。回答后继续澄清，独立检查通过才建单。

- **默认项目**沿单队列继续开发。不同工单在独立工作树中并行执行，机器按项目规则串行集成。可用 `factory status` 查看进度。
- **本仓库**启用了[三条生产线](docs/pipelines.md)。`factory run` 建立 Issue 后停在 `planned`。授权人标记 `factory:ready` 后，由 `factory start` 调度开发。带 `factory:merge` 的 PR 或 MR 仍须通过交付门禁。

## 看板

运行 `factory web --port 4317`，在浏览器打开 [127.0.0.1:4317](http://127.0.0.1:4317)。下图来自隔离的示例项目。

**先看哪里需要你。** 八张工单中有两张正在执行，另有两张需要处理。右侧入口能直接筛出待澄清和待人工确认的工单。

![只读看板显示八张订单系统工单、并发占用和待处理事项](docs/images/board.png)

**点开 APP-128 看进度。** 这张工单已完成自动检查，正在独立评审。时间线记录每个阶段的执行时间。看板显示标题，隐藏工单正文和原始日志。

![APP-128 的首次执行记录，从起草规格到独立评审共八个事件](docs/images/ticket.png)

## 更新与深入阅读

升级 CLI 后，在项目中用 `factory update agents --dry-run` 预览，再运行 `factory update agents` 原地刷新已安装岗位。只更新一个团队可用 `factory update agents orca --team-name MyName`。

- [运行手册](docs/operations.md)涵盖安装、知识库、人工审批与恢复。
- [架构说明](docs/architecture.md)和[流程契约](src/contract.mjs)解释各岗位与机器门禁的分工。
- [规格工单](docs/specification.md)介绍需求拆解和澄清。[存储](docs/storage.md)与[复盘](docs/evolution.md)介绍运行记录如何留存和使用。

工厂借鉴了 [AI Software Factory](https://github.com/patchy631/ai-software-factory) 的流程设计。项目采用 [MIT 许可证](LICENSE)，引入的技能见[第三方许可](THIRD_PARTY.md)。
