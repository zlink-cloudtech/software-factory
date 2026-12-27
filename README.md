# 软件工厂

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

> 启用 `pipelines` 后，`factory run` 在发布 Issue 后停止。人工就绪、开发与交付请按[三条生产线](docs/pipelines.md)操作。下文的单队列流程适用于未启用此配置的项目。

给软件项目一条可复核的本地交付流程。提交带验收条件的工单后，工厂并发处理无依赖的任务，独立检查和评审每个候选版本，再逐个合入当前项目的基线分支。

工厂借鉴 [AI Software Factory](https://github.com/patchy631/ai-software-factory) 的做法。不同工单在独立工作树中并行开发，机器按项目规则检查并串行集成。模型只能提供变更、证据和建议，回复中的 `PASS`、`FAIL`、`MERGE` 或 `HOLD` 都不决定流转。

[标准团队](teams/standard.json) 定义岗位职责，[流程契约](src/contract.mjs) 定义阶段、权限和默认名称。引擎负责 Git 提交、检查及本地合并。

## 首次接入

准备 Node.js 22.13 及以上版本和 Git。按运行器另需已登录并能在终端运行的 Codex、DSH 或 Orca。核心 CLI `factory` 只在工厂源码和 `npm pack` 生成的发行包里；`dist/<平台>` 是原生插件产物，不含 `src/` 与 `bin/`，不能自举运行，所有平台都调用 PATH 中的共享 `factory` CLI。

从 npm 安装命令：

```sh
npm install -g @zlink-cloudtech/software-factory
```

从源码开发时，在工厂仓库链接 CLI：

```sh
npm link
```

或打包安装，安装后同样可用 `factory` 与 `factory build`：

```sh
npm pack
npm install -g ./zlink-cloudtech-software-factory-*.tgz
```

单独打包原生插件时，在工厂仓库执行：

```sh
factory build
factory build dsh --out my-dist
```

`factory build` 默认构建 `orca`、`codex`、`dsh` 全部平台到当前目录的 `dist/`，可只构建一个平台并用 `--out` 改输出位置。

切到要修改的目标项目根目录，确认 Git 工作树干净并处于预期基线分支。任选一个平台安装，可先加 `--dry-run` 预览：

```sh
factory install codex
factory install dsh
factory install orca --team-name MyName --setup
```

- `factory install dsh` 默认通过 `dsh plugin --profile web add link:<项目/.factory/tools/dsh>` 把项目包注册到 DSH 的 `web` profile，需要本机 `dsh` 命令，可能触发 profile 重启，`.factory/tools/dsh` 目录须保留。`--project-only` 只安装项目包不调用 DSH。完整选项见[运行手册](docs/operations.md#构建与安装)。
- `factory install codex` 写入 `.codex/agents/` 下七个岗位 TOML，并在 `.factory/tools/codex` 放置 Codex 原生插件目录，用户在 Codex 插件市场中选择启用。
- Orca 的 `--setup` 从普通终端开始。机主在 Orca 中确认每个新岗位，工厂绑定七个 ID、安装技能并同步原生群。已有七个对应机器人时改用 `factory install orca --team-name MyName --bots --wait`。

然后初始化项目配置：

```sh
factory init --runner codex
```

`--runner` 可选 `codex`、`dsh` 或 `orca`。在 `.factory/config.json` 中设置 `check`（默认 `npm test`），例如 `["cargo", "test"]` 或 `["go", "test", "./..."]`。设置好 Git 提交身份后提交配置。

**只在可信环境运行。** 工厂在人工批准前就可能执行候选代码。工作树不隔离系统权限，请先配置[检查环境与保护路径](docs/operations.md#配置与权限)。

工厂默认只写英文文档。要用中文起草、英文作为译本，在 `.factory/config.json` 中设置 `"docs": {"languages":["en","zh"],"primary":"zh"}`，用 `factory docs check` 核对[文档语言与配对](docs/operations.md#文档语言)。

用 `factory docs init --dry-run` 预览决策目录，再运行 `factory docs init` 补齐缺失文件。新增页面前，先确定[事实归属与目标读者](docs/documentation.md)。

要在 Orca 群中执行工单，初始化时选 `factory init --runner orca`。先用 `factory bots --native` 和 `factory group --dry-run` 核对已命名团队的七个机器人和原生群。普通终端即可启动，岗位在各自的固定群会话中执行和回复。详见[原生群派单](docs/operations.md#orca-run)。

## 升级后刷新岗位

在目标项目里运行 `factory update agents --dry-run` 预览，再运行 `factory update agents` 原地刷新全部已安装平台。也可以只更新一个平台。

- `factory update agents orca --team-name MyName` 核对当前绑定，刷新机器人技能和已托管的身份文件，保留原 ID 和群。
- `factory update agents codex` 刷新项目代理和插件源。加 `--activate` 同步刷新 Codex 插件缓存。
- `factory update agents dsh` 更新链接指向的插件包，DSH 下次启动时加载新技能。

旧写法 `factory update [target]` 仍可用。前缀校验与 `--latest` 的行为见[运行手册](docs/operations.md#更新本项目)。

## 跑一张普通工单

产品 Planner 从用户问题出发，技术 Planner 按已澄清的验收结果拆解任务。`feat`、`doc` 默认从产品开始，`bug`、`refactor` 默认走技术入口。涉及产品决策的缺陷可加 `--entry product`。每轮最多五题，答完重新扫描，直到没有新问题。用 `factory metrics` 比较最近 48 小时与此前 48 小时。

**运行前请核对目标仓库并脱敏**。规格通过后，引擎默认通过 `gh` 创建 Issue。只跑本地队列时，在 `.factory/config.json` 设置 `"issues":{"provider":"none"}`。用 `--type feat` 选择需求类型，执行 `factory spec show T-1` 查看待答问题。详见[规格与 Issue 配置](docs/specification.md)。

以下示例给普通软件工单和 README 工单，请改成自己的需求：

```sh
factory add T-1 "修复空输入处理" "空输入返回明确错误并附测试。"
factory add DOC-1 "补充 README 快速开始" "在快速开始新增一段 factory web 看板说明。" --kind readme
factory add T-2 "补充回归测试" "覆盖空输入与正常输入。" --after T-1
factory run --watch
```

`--kind` 可选 `software`、`skill`、`mcp` 或 `readme`，省略时为 `software`；它只改变验收证据和岗位提示，不改变合并门禁。详见[复盘与演进](docs/evolution.md#生产力分支与文档交付)。

在另一个终端启动只读看板查看进度。

```sh
factory web --port 0
```

## 合并门禁与人工批准

机器检查通过、独立评审完成后，引擎按 `.factory/config.json` 的 `merge` 规则分流。默认 `risk-based` 在命中 `humanPaths` 或增删行数之和超过 400 时转人工。`manual` 全部转人工，`auto` 跳过常规风险分流。无法统计行数或添加工单时指定 `--require-human`，任何模式都要人工确认。人工批准不能绕过保护规则。

运行 `factory status`，找到 `state` 为 `needs-human` 的工单，复制它的完整 `head`。请亲自按[运行手册](docs/operations.md#合并门禁与人工批准)核对 `git diff <base> <head>`、检查记录和评审证据。以下命令选一条，替换工单号、完整提交和理由，按本机终端提示回输确认。

```sh
factory approve T-1 --head "完整候选SHA" --reason "已核对差异与检查证据"
factory reject T-1 --head "完整候选SHA" --reason "改动范围超出需求"
```

批准仅让候选进入持久化队列 `merge-queued`。`factory run` 或正在运行的 `factory run --watch` 会在最新基线上复验；默认 `delivery.mode` 为 `local`，只快进本地分支、永不自动推送。拒绝后进入终态 `rejected`。

工单进入 `needs-human` 后，可运行 `factory advise T-1` 获取[审批建议](docs/operations.md#审批建议)，判断是否需要专家复核。建议不能代替人工批准或触发合并。

## 以拉取请求交付

在 `.factory/config.json` 设置 `"delivery": {"mode": "pull-request"}`（工厂自身仓库已开启）后，集成检查通过不会直接快进，候选进入 `pr-ready`。操作员在终端执行：

```sh
factory pr open T-1
```

命令用 GitHub 的 `origin` 上传工单分支并创建或复用 PR，进入 `pr-open`。本仓库为低风险工单开启了自动合并。只有基线和候选未变、GitHub 强制检查全部通过且无需人工确认时，运行中的工厂才会请求合并。合并后在本地 `git pull --ff-only`，再执行 `factory pr sync T-1` 核对 PR 头 SHA、目标分支、合并状态与本地基线中的合并提交，才标为 `merged` 并释放依赖。`pull-request` 下即使 `auto` 或已人工批准也不会直接快进；依赖细节与远端基线限制见[运行手册](docs/operations.md#交付方式)。

批量完成后执行 `factory retro` 生成复盘报告，加 `--write` 写入笔记目录，人工筛选后再开改进工单。

## 文档

- [运行手册](docs/operations.md)：构建、安装、升级、Orca 团队、合并门禁与人工批准、运行器、检查环境、知识库、失败处理与下游恢复。
- [架构说明](docs/architecture.md)：流程核心、平台适配面与扩展方式。
- [复盘与演进](docs/evolution.md)：每周复盘、技能/MCP/README 交付分支与知识晋升门槛。
- [产品入口示例](docs/product/index.md)：用户目标与验收边界示例。
- [MIT 许可证](LICENSE) 和 [第三方技能许可证](THIRD_PARTY.md)。

## 检查与发布

提交到 `main` 或发起拉取请求时，GitHub Actions 分别运行 Lint 与 CI。本地可执行 `npm run lint` 和 `npm run check`。维护者推送与 `package.json` 版本一致的稳定版标签（如 `v0.3.0`）时，Release 会重新检查源码、测试、打包，并将通过验证的压缩包公开发布到 npmjs。
