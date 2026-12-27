# 软件工厂

给软件项目一条可复核的本地交付流程。提交带验收条件的工单后，工厂并发处理无依赖的任务，独立检查和评审每个候选版本，再逐个合入当前项目的基线分支。

工厂借鉴 [AI Software Factory](https://github.com/patchy631/ai-software-factory) 的做法。每张工单使用隔离工作树，规划、实现、评审和审批由不同岗位负责。团队根据检查与评审证据决定能否合入，再通过复盘把问题变成改进工单。

标准团队定义在 [teams/standard.json](teams/standard.json)，阶段与权限由 [src/contract.mjs](src/contract.mjs) 给出。默认岗位名称来自 `src/contract.mjs` 的 `botMap`。所有岗位只交证据，提交、检查、合并与快进由运行器完成。

## 首次接入

准备 Node.js 22 及以上版本和 Git。按运行器另需已登录并能在终端运行的 Codex、DSH 或 Orca。核心 CLI `factory` 只在工厂源码和 `npm pack` 生成的发行包里；`dist/<平台>` 是原生插件产物，不含 `src/` 与 `bin/`，不能自举运行，所有平台都调用 PATH 中的共享 `factory` CLI。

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
- `factory install codex` 写入 `.codex/agents/` 下六个岗位 TOML，并在 `.factory/tools/codex` 放置 Codex 原生插件目录，用户在 Codex 插件市场中选择启用。
- Orca 的 `--setup` 从普通终端开始。机主在 Orca 中确认每个新岗位，工厂绑定六个 ID、安装技能并同步原生群。已有六个对应机器人时改用 `factory install orca --team-name MyName --bots --wait`。

然后初始化项目配置：

```sh
factory init --runner codex
```

`--runner` 可选 `codex`、`dsh` 或 `orca`。打开 `.factory/config.json`，把 `check` 设成适合该项目语言的检查命令，例如 `["cargo", "test"]` 或 `["go", "test", "./..."]`，默认命令为 `npm test`。设置好 Git 提交身份后提交配置。

工厂默认只写英文文档。要用中文起草、英文作为译本，在 `.factory/config.json` 中设置 `"docs": {"languages":["en","zh"],"primary":"zh"}`，用 `factory docs check` 核对[文档语言与配对](docs/operations.md#文档语言)。

要在 Orca 群中执行工单，初始化时选 `factory init --runner orca`。先用 `factory bots --native` 和 `factory group --dry-run` 核对已命名团队的六个机器人和原生群。普通终端即可启动，岗位在各自的固定群会话中执行和回复。详见[原生群派单](docs/operations.md#orca-run)。

## 升级后刷新岗位

在目标项目里运行 `factory update agents --dry-run` 预览，再运行 `factory update agents` 原地刷新全部已安装平台。也可以只更新一个平台。

- `factory update agents orca --team-name MyName` 核对当前绑定，刷新机器人技能和已托管的身份文件，保留原 ID 和群。
- `factory update agents codex` 刷新项目代理和插件源。加 `--activate` 同步刷新 Codex 插件缓存。
- `factory update agents dsh` 更新链接指向的插件包，DSH 下次启动时加载新技能。

旧写法 `factory update [target]` 仍可用。前缀校验与 `--latest` 的行为见[运行手册](docs/operations.md#更新本项目)。

## 跑一张普通工单

以下示例给普通软件工单和 README 工单，请改成自己的需求：

```sh
factory add T-1 "修复空输入处理" "空输入返回明确错误并附测试。"
factory add DOC-1 "补充 README 快速开始" "在快速开始新增一段 factory web 看板说明。" --kind readme
factory add T-2 "补充回归测试" "覆盖空输入与正常输入。" --after T-1
factory run --watch
```

`--kind` 可选 `software`、`skill`、`mcp` 或 `readme`，省略时为 `software`；它只改变验收证据和岗位提示，不改变审批流程。详见[复盘与演进](docs/evolution.md#生产力分支与文档交付)。

在另一个终端执行下面的命令，可以用只读看板查看阶段与证据：

```sh
factory web --port 0
```

批量完成后执行 `factory retro` 生成复盘报告，加 `--write` 写入笔记目录，人工筛选后再开改进工单。

## 文档

- [运行手册](docs/operations.md)：构建、安装、升级、Orca 团队、运行器、检查环境、知识库、失败处理与下游恢复。
- [架构说明](docs/architecture.md)：流程核心、平台适配面与扩展方式。
- [复盘与演进](docs/evolution.md)：每周复盘、技能/MCP/README 交付分支与知识晋升门槛。
- [产品入口示例](docs/product/index.md)：用户目标与验收边界示例。
- [MIT 许可证](LICENSE) 和 [第三方技能许可证](THIRD_PARTY.md)。

## 检查与发布

提交到 `main` 或发起拉取请求时，GitHub Actions 分别运行 Lint 与 CI。本地可执行 `npm run lint` 和 `npm run check`。维护者推送与 `package.json` 版本一致的稳定版标签（如 `v0.3.0`）时，Release 会重新检查源码、测试、打包，并将通过验证的压缩包公开发布到 npmjs。
