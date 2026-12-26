# 软件工厂

给软件项目一条可复核的本地交付流程。提交带验收条件的工单后，工厂并发处理无依赖的任务，独立检查和评审每个候选版本，再逐个合入当前项目的基线分支。

核心提炼自 [AI Software Factory](https://github.com/patchy631/ai-software-factory) 的思路。用隔离工作树承载每张工单，用独立的新会话把规划、实现、评审分开，用可复核的证据和独立审批守住合入，用复盘把问题变成改进工单。

标准团队定义在 [teams/standard.json](teams/standard.json)，阶段与权限由 [src/contract.mjs](src/contract.mjs) 给出。默认岗位名称来自 `src/contract.mjs` 的 `botMap`。

- `coordinator` 协调员 Factory Coordinator，拆分小工单、声明依赖、派发和复盘，不改代码
- `spec` 规格 Factory Planner，只读，写清依据、验收条件和缺口
- `build` 实现 Factory Builder，在隔离工作树内改代码并自测，不提交
- `review` 评审 Factory Inspector，只读，重跑取证，末行给 PASS 或 FAIL
- `repair` 修复 Factory Fixer，只按编号缺陷做最小修补，不自审
- `approve` 审批 Factory Approver，只读，核对范围与证据，末行给 MERGE 或 HOLD

工单阶段依次为 `queued`、`start`、`spec`、`build`、`check`、`review`、`approve`、`integrate`、`integration-check`、`fast-forward`、`merged`。另有 `held`、`failed` 和按需 `retro`。检查或评审失败交给新的修复会话，再重新检查和评审。提交、检查、合并和快进由运行器完成。

## 首次接入

准备 Node.js 22 及以上版本和 Git。按运行器另需已登录并能在终端运行的 Codex、DSH 或 Orca。核心 CLI `factory` 只在工厂源码和 `npm pack` 生成的发行包里。`dist/<平台>` 是原生插件产物，不含 `src/` 与 `bin/`，也不能自举运行，所有平台都调用 PATH 中的共享 `factory` CLI。

从 npm 安装命令行工具。

```sh
npm install -g @zlink-cloudtech/software-factory
```

从源码开发时，在工厂仓库链接 CLI。

```sh
npm link
```

也可以打包安装，安装后同样可用 `factory` 与 `factory build`。

```sh
npm pack
npm install -g ./zlink-cloudtech-software-factory-*.tgz
```

需要单独打包原生插件时，在工厂仓库执行 `factory build`，默认构建 `orca`、`codex`、`dsh` 全部平台到当前目录的 `dist/`。可只构建一个平台，并用 `--out 目录` 改输出位置。

```sh
factory build
factory build dsh --out my-dist
```

切到要修改的目标项目根目录，确认 Git 工作树干净并处于预期基线分支。任选一个平台安装，可先加 `--dry-run` 预览。DSH 默认还会向用户的 `web` profile 注册插件。

```sh
factory install codex
factory install dsh
factory install orca
```

- `factory install dsh` 默认把 `.factory/tools/dsh` 项目包通过 `dsh plugin --profile web add link:<项目/.factory/tools/dsh>` 原生注册到 DSH 的 `web` profile。需要本机 `dsh` 命令，可能触发 profile 重启，`.factory/tools/dsh` 目录须保留。同名包重装时链接到当前项目。`factory run` 使用 DSH 时调用独立的 headless 进程，岗位指令由核心传入。若还需在该环境直接使用原生技能，另运行 `factory install dsh --profile headless`。`--project-only` 只安装项目包不调用 DSH，`--dry-run` 不调用 DSH。项目包结构为 `package.json`（声明 `dsh.bundle.patch` 与 `cordis.patch.yml`）、`cordis.patch.yml` 和 `skills/<team>-dsh-<role>/`，不写入 `.agents/skills/` 下六个岗位技能。
- `factory install codex` 写入 `.codex/agents/` 下六个岗位的 TOML，生成项目 `.agents/plugins/marketplace.json`（已存在则保留），并在 `.factory/tools/codex` 放置含 `plugin.json`、`.codex-plugin/plugin.json` 和 `skills/` 的插件目录。用户在 Codex 原生插件市场中选择启用。
- `factory install orca` 写入项目 `orca.yaml`、`.factory/tools/orca/bots/` 下六份岗位定义和原生侧栏 `orca-plugin.json`。默认团队为 Factory Team，六个岗位为 `Factory Coordinator`、`Factory Planner`、`Factory Builder`、`Factory Inspector`、`Factory Fixer`、`Factory Approver`；首次安装只生成 Orca 团队计划，未注册的机器人报告 `pending`，原生机器人仍由 Orca 聊天中的创建卡片按原流程确认。`--team` 只选择模板，`--team-name` 与 `--bot-prefix` 分开设置；`--team-name MyName` 得到 MyName Team 与 MyName 六岗，`--bot-prefix` 单独覆盖岗位前缀。`factory install orca --bots --wait` 在六岗绑定完成后自动同步原生群；已绑定实例升级重跑 `factory install orca` 也会同步，`--project-only` 跳过同步。如需同时启用侧栏，使用 `factory install orca --activate`。首次安装按 Orca 返回的指纹核准。侧栏是静态参考，实时看板改用 `factory web`。

项目安装使用 `factory install codex --activate` 可同时调用 Codex 注册本地市场并启用插件。用 Orca 运行时，在 Orca 终端中由工厂调用 Codex 或 DSH 执行各阶段，无需预先建机器人。

### Orca 项目团队实例

`factory install orca --team standard --team-name "Payments 工厂" --bot-prefix Payments` 生成独立的项目团队，原生名称为 `Payments Coordinator`、`Payments Planner`、`Payments Builder`、`Payments Inspector`、`Payments Fixer`、`Payments Approver`，即用前缀替换 `Factory`。生效实例保存在 `.factory/installs/orca.json`，同项目一次只有一个活动实例，同名不同成员不改动原绑定，旧机器人保持不变。

`factory workflow` 查看团队流程与机器人映射，`factory bots --native` 查看 Orca 实际注册情况。

- 没有旧机器人时，可在 Orca 手工新建六个，名字须与 `factory workflow` 相符。
- 已有 Orca bot 时，`factory bots --offer [--agent dsh] [--dry-run]` 只在现有 bot 聊天里显式运行，向机主提议六张创建卡片。原生机器人创建卡片仍由所有者点击 Create bot 确认，工厂不能自动确认。建议先 `--dry-run`，已有待处理提议不要重复提交。
- 机器人齐备后执行 `factory install orca --bots --wait`，等待全部注册完成，固定六个原生 ID 并绑定技能；绑定完成后自动同步原生群，已绑定实例升级重跑也会同步。独立检查或补建群用 `factory group [--dry-run]`，`factory install orca --project-only` 跳过同步。群同步需要 macOS Orca 1.4.321，原生界面须已解锁、授予辅助功能权限并显示 Bots 侧栏；通过 `sqlite3` 只读核对群名与六个机器人 ID，同名但成员不同的群不修改。启动时遇到同名换 ID，工厂会在领取工单前停止。若新建机器人的默认身份限制写入，核对六个 ID 后可执行 `factory install orca --takeover` 备份并替换其身份。

多实例共用同一项目时，一次只保留一个活动实例。切换前先停 watcher，回切时用 `--team-name` 并加 `--bots --wait`。

然后初始化项目配置，写入 `.factory/config.json`。

```sh
factory init --runner codex
```

`--runner` 可选 `codex`、`dsh` 或 `orca`。打开配置文件，把 `check` 设成适合该项目语言的检查命令，例如 `["cargo", "test"]` 或 `["go", "test", "./..."]`，默认命令为 `npm test`。工作树提供方由 `workspaceProvider` 选择 `orca` 或 `git`，默认 runner 为 `orca` 时用 `orca worktree`，其余 headless runner 用 `git worktree`。审核变动后设置好 Git 提交身份并提交。

## 跑一张普通工单

以下示例给一个普通软件工单，请改成自己的需求。

```sh
factory add T-1 "修复空输入处理" "空输入返回明确错误并附测试。"
factory add T-2 "补充回归测试" "覆盖空输入与正常输入。" --after T-1
factory run --watch
```

在另一个终端执行 `factory web --port 0` 打开只读看板，查看各工单阶段与证据。单独启用的 Orca 侧栏只展示静态岗位和流程，实时状态以 `factory web` 为准。

批量完成后执行 `factory retro` 生成复盘，加 `--write` 写入笔记目录，人工筛选后再开改进工单。

- [运行手册](docs/operations.md) 涵盖安装细节、运行器、检查环境、知识库与失败处理。
- [架构说明](docs/architecture.md) 说明流程核心、平台适配面和扩展方式。
- [复盘与演进](docs/evolution.md) 说明如何把复盘建议变成独立审核的工单。
- 修改工厂源码后，在工厂仓库执行 `npm run check` 构建并测试。
- [MIT 许可证](LICENSE) 说明本项目的许可与使用条件。

## 检查与发布

提交到 `main` 或发起拉取请求时，GitHub Actions 分别运行 Lint 与 CI。本地可执行 `npm run lint` 和 `npm run check`。

维护者推送与 `package.json` 版本一致的稳定版标签（如 `v0.2.2`）时，Release 会重新检查源码、测试、打包，并将通过验证的压缩包公开发布到 npmjs。仓库需要为 `release.yml` 配置 npm 可信发布，或提供有发布权限的 GitHub Actions 密钥 `NPM_TOKEN`。重跑时仅跳过内容相同的已发布版本。
