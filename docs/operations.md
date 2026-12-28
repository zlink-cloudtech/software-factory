# 软件工厂运行手册

> 启用 `pipelines` 后，`factory run` 在发布 Issue 后停止。人工就绪、开发与交付请按[三条生产线](pipelines.md)操作。下文的单队列流程适用于未启用此配置的项目。

运行 `factory storage status` 查看 `dir`，下文以 `<state>` 表示该目录。详见[存储与迁移](storage.md)。

以下命令在目标项目的 Git 根目录执行。默认使用 `standard` 团队，岗位和默认机器人名称以 `src/contract.mjs` 与 `teams/standard.json` 为准。首次接入和提交步骤见 [README](../README.md)。

## 构建与安装

```sh
factory build [orca|codex|dsh] [--team team] [--out path]
factory install <orca|codex|dsh> [--dry-run] [--team team] [--bots] [--takeover]
factory install orca [--team template] [--team-name "display name"] [--bot-prefix prefix] [--project-only] [--dry-run]
factory install orca --team-name MyName --setup [--dry-run]
factory install orca --bots --wait
factory group [--dry-run | --wait | --confirm <digest>] [--foreground]
factory intake --check
factory install dsh [--profile name | --project-only] [--dry-run] [--team team]
factory install codex --activate
factory install orca --activate [--approve fingerprint]
factory update agents [orca|codex|dsh] [--dry-run] [--latest]
factory update agents orca [--team-name name] [--bot-prefix prefix]
factory update agents codex [--activate]
factory init --runner <orca|codex|dsh> [--team team]
factory workflow [--team team]
factory bots [--native]
factory bots --offer [--agent dsh] [--dry-run]
factory add <id> <title> <body> [--after <id,id>] [--kind software|skill|mcp|readme] [--require-human]
factory run [--watch]
factory status
factory approve <id> --head <full candidate SHA> --reason <reason>
factory reject <id> --head <full candidate SHA> --reason <reason>
factory pr open <id>
factory pr sync <id>
factory retry <id>
```

核心 CLI `factory` 只在工厂源码和 `npm pack` 生成的发行包里。`factory build` 根据 `teams/<team>.json` 渲染原生插件包，默认构建 `orca`、`codex`、`dsh` 全部平台到当前目录的 `dist/`，可只构建一个平台，并用 `--out` 指定输出目录。`dist/<platform>` 只是原生插件包，不含 `src/` 与 `bin/`，不能自举运行，各平台插件都复用 PATH 中的 `factory` CLI。

`factory install` 先在临时目录构建目标平台，再安装到目标项目，不改动任何 `dist/`。平台包位于 `.factory/tools/<platform>/`，项目技能入口 `.agents/skills/<team>-factory-<platform>/SKILL.md`，安装记录位于 `.factory/installs/<platform>.json`。多个平台可共存。先用 `--dry-run` 预览。安装器保留项目已有的非托管 `AGENTS.md`、`orca.yaml` 与 `.agents/plugins/marketplace.json`，拒绝覆盖本地改过的托管文件。升级适配时重跑对应安装命令。

`standard` 包含协调员和六个岗位。`Factory Coordinator` 只建议拆单、跟踪进度和汇总复盘，由操作员决定入队与重试。其余[岗位及默认名称](#原生群派单)由 `src/contract.mjs` 的 `botMap` 给出。只有 `build` 和 `repair` 能在获派工作树内写文件。

| 平台 | 项目内安装内容 |
| --- | --- |
| `orca` | 项目级 `orca.yaml`、`.factory/tools/orca/bots/<role>/SOUL.md` 与 `SKILL.md` 七份岗位定义、原生侧栏 `orca-plugin.json` 与 `panel/index.html` |
| `codex` | `.codex/agents/` 下七个岗位 TOML，项目 `.agents/plugins/marketplace.json`（已存在则保留），`.factory/tools/codex/` 下 `plugin.json`、`.codex-plugin/plugin.json` 和 `skills/` |
| `dsh` | `.factory/tools/dsh/` 下 `package.json`、`cordis.patch.yml` 与 `skills/<team>-dsh-<role>/`，不写入 `.agents/skills/` 下的七个岗位技能 |

安装完所需适配后，运行 `factory init --runner codex`、`factory init --runner dsh` 或 `factory init --runner orca` 生成 `.factory/config.json`。重复执行 `init` 会补全 `.gitignore` 并保留原配置。

### 更新本项目

升级 CLI 后，在目标项目运行以下命令。旧写法 `factory update [target]` 与 `factory update agents [target]` 等价。

```sh
factory update agents --dry-run
factory update agents
factory update agents orca --team-name MyName --bot-prefix "MyName Dev"
factory update agents codex --activate
factory update agents dsh
```

省略目标时先预检所有已安装平台，全部通过后才依次写入。若写入期间失败，已更新的平台不会自动回滚。默认使用当前 CLI。`--latest` 会从 npmjs 临时获取新版 CLI，不替换全局安装。`--latest --dry-run` 仅列计划，不联网。

- **Orca** 刷新项目文件、已绑定机器人的技能和工厂已托管的 `SOUL.md`，保留 `bot.json`、机器人 ID、会话和群。只安装项目文件时仅更新项目。显式指定 `orca` 才可添加 `--team-name` 或 `--bot-prefix`。可单独使用，也可同时使用。它们只用于精确核对当前项目的原生绑定，不能改名、改绑或选择历史实例。上例适用于团队名为 `MyName` 且前缀为 `MyName Dev` 的安装。未绑定、参数重复或名称不匹配时，命令在下载和写入前停止。旧版具名团队如缺少固定 ID，先用 `factory bots --native` 核对成员，再用 `factory install orca --bots --wait` 绑定现有机器人。
- **Codex** 刷新 `.codex/agents/` 和 `.factory/tools/codex/`。默认保留已激活插件的缓存。显式指定 `codex --activate` 会在项目更新后调用 Codex 注册本地市场并启用插件，刷新缓存。若激活失败，项目文件已更新，核对市场来源后可重试同一命令。
- **DSH** 原地更新 `.factory/tools/dsh/`，保留已有 profile 的链接和登记。更新已链接的插件前，会调用本机 DSH 预检各关联 profile 的候选组合。旧版仅有技能的插件也会获得 Agent Preset。重启 DSH 并新建会话后使用，已有会话保留原组合。

### 平台原生启用

Codex 和 Orca 默认写入项目文件。如需同时调用本机的插件管理器，使用 `factory install codex --activate` 或 `factory install orca --activate`。Codex 将项目登记为本地市场并安装插件。Orca 如果要求审批，请核对来源、权限和内容，用它提供的指纹执行 `factory install orca --activate --approve <fingerprint>`。插件内容变化时旧指纹会失效。

#### DSH 预设和技能

在目标项目运行 `factory install dsh`。默认只向 DSH 的 `web` profile 注册一个本地插件，预设和技能都来自 `.factory/tools/dsh`，请保留此目录。重启 DSH Web 并新建会话。内置预设和默认模型保持原样，工厂技能仅挂载在工厂预设内。

在 DSH Web 新建会话，选择 Agent Preset **Software Factory · standard**（默认团队，ID 为 `software-factory.standard`）。例如，请协调员分别委派产品与技术规划，再汇总差异。协调员通过原生 `subagent` 的 `agent_preset` 委派 `spec`、`tech`、`build`、`review` 和 `repair`。每个岗位也可手选。`approve` 仅供人工按需选择，用于整理证据，无审批权。需要 DSH 共享任务板时，在会话中开启 Team。插件将岗位技能和预设一起注册，保留你的默认预设、模型和权限配置。

子任务共享当前工作区。仅在已分配的隔离工作树里授权实现或修复。其他岗位的预设不添加写文件和 Shell 工具。手选预设无法强制只读，宿主插件可能提供额外工具，请核对 DSH 会话的实际权限。交付继续由 `factory start` 调度 `dsh headless` 并执行机器门禁，Team 任务板不触发提交或合并。

#### Headless、更新与移除

需要命令行岗位时单独运行 `factory install dsh --profile headless`。它只注册到 `headless`。这个入口沿用逐岗调度和默认模型，不提供预设选择参数。配置好模型后，可从项目根目录试用只读岗位。

```sh
dsh headless --json --permission-mode read-only --approval-policy never 'Load standard-dsh-spec and list questions to clarify before exporting a report'
```

- 用 `factory install dsh --dry-run` 查看项目计划。预览不调用 DSH。`--project-only` 只部署项目文件，不注册新链接。已链接的目录仍受保护。
- 用 `factory update agents dsh` 原地刷新旧插件，保留登记和链接。多个 profile 共用同一目录时先统一更新，再按需安装。已在运行的会话需要重新打开。
- 工厂写入前会检查受管文件和 DSH 有效组合。若提示冲突，先备份个人修改，用 `dsh --profile web --dump-config` 在本机核对同名预设、重复 ID 和禁用补丁。恢复受管文件及原有链接，或选择独立 profile。不要把完整配置贴到公开工单。
- 移除时按目标执行 `dsh plugin --profile web remove software-factory-standard-dsh` 或 `dsh plugin --profile headless remove software-factory-standard-dsh`。保留其他 profile 还在用的目录。自定义团队请替换包名中的 `standard`。

`factory install codex` 生成的 `.factory/tools/codex` 是 Codex 原生插件目录，用户在 Codex 原生插件市场中选择启用。

`factory install orca` 生成原生侧栏 `orca-plugin.json` 与 `panel/index.html`。安装后在项目运行 `orca plugin install ./.factory/tools/orca`，批准指纹后启用静态岗位与流程侧栏。侧栏只展示岗位与流程参考，实时看板使用 `factory web`。

<a id="orca-run"></a>
## 用 Orca 执行工单

`factory install orca` 生成项目版 Orca 配置、七份岗位定义与原生侧栏。七个岗位的 `SOUL.md` 和 `SKILL.md` 位于 `.factory/tools/orca/bots/<role>/`，项目级 `orca.yaml` 提供启动命令，`orca-plugin.json` 提供静态侧栏。安装默认只在项目内写入，不需要预建原生 bot，也不改 `HOME`。

在普通终端运行 `factory run --watch` 即可。执行队列的是独立的 `factory run` 进程。默认运行器由 `runner` 指定，`runners` 可按岗位覆盖。任何岗位使用 `orca` 都要求已命名的活动实例、七个不同的已绑定机器人 ID 和对应的本机原生群。核验失败时不会领取工单，也不会改走私聊。

### 在群里提需求和查进度

新建的群由本队 Coordinator 默认接待。打开群主对话，直接发送纯文字，无需提及机器人。已有群若由 Approver 接话，可先显式提及本队 Coordinator。提及其他岗位适合咨询，不会自动登记。只认工厂返回的工单 ID 和状态，拆分建议本身没有入队。

| 机主想做什么 | 群消息示例 | 核对结果 |
|---|---|---|
| 登记需求 | `factory CLI需要支持查看版本` | 收到唯一的 `ORCA-…`、类型、入口和队列状态。歧义消息会先收到摘要和确认码，在 24 小时内用下一条消息回复 `确认提交 ABCD1234`，替换示例码。 |
| 澄清 | 直接回复，逐题一行或用列表。核对预览后回复 `ok` 或“确认”。 | 只填当前待答问题，原话按顺序对应。15 分钟内紧接预览确认，或回复取消。多张工单先选目标。需要跳答时仍可发 `ORCA-0123456789abcdef R1 Q2 保留原输出`。 |
| 查进度 | `查进度 ORCA-0123456789abcdef` 或 `查进度 #31` | 按工单或关联 Issue 查看阶段、下一步及已知 PR。CLI 工单沿用原入口作答。 |
| 恢复 | `查进度` | 按提示补编号。回执不明时先用 `factory status` 核实，避免重发。服务离线时已入队的工单会等待领取。 |

机主可用 `factory group --dry-run` 查看 `reply.current` 与 `reply.expectedName`。普通升级保留已有选择。校准时打开目标群，在输入框的 **回复** 菜单选择本队 Coordinator，或核对预览后在该群打开时执行 `factory group --confirm <digest>`。macOS 拒绝后台菜单时，机主可在命令末尾显式加 `--foreground`，这会占用前台。锁屏或校验失败时先恢复界面，再重新预览。核对 `reply.status` 为 `ready`，群成员齐全只证明绑定成功。

在受信任的主分支配置[三条生产线](pipelines.md)后，更新已绑定机器人并检查入口，然后常驻运行需求线。

```sh
factory update agents orca
factory intake --check
factory planning run --watch
```

若由另一份检出运行服务，在安装项目的 `.factory/local.json` 中用 `orcaIntakeRoot` 指向其绝对路径。两边必须绑定同一仓库及七个相同岗位 ID。不要将本机路径提交入库。只有需求服务可以发出原群澄清与正式 Issue 通知，入池后仍须人工标就绪。

`factory intake --message <UUID>` 仅供 Coordinator 使用，UUID 来自本次原生唤醒头。首版只处理本机机主在绑定群主对话中发给单个 Coordinator 的当前文字消息，不支持图片、子线程、转发和机器人代答。不要在群内提供凭据。进度通知会校验原始正文和一次性排程。Orca 准时或延迟执行时附加的说明必须与原定时间一致。通知未到或校验失败时，在原群发送 `status <ticket ID>`，避免重复提交。查询显示的是工厂记录，人工在仓库关闭 Issue 或合并 PR 后请同时核对仓库状态。

### 项目团队实例

原有六岗 Orca 的机器人和群保持不变。升级时使用未占用的名称与前缀，例如 `factory install orca --setup --team-name Next --bot-prefix Next` 创建独立七岗团队。原地刷新无法确认新增技术岗的身份。切换后用 `factory bots --native` 与 `factory group --dry-run` 核对。

`--team` 选择团队模板，`--team-name` 设置实例的显示名，`--bot-prefix` 设置实例的原生机器人名前缀。三者分开：`--team` 只是模板，另外两个决定本项目的原生名称。默认团队为 Factory Team，七个岗位为 `Factory Coordinator`、`Factory Planner`、`Factory Tech Planner`、`Factory Builder`、`Factory Inspector`、`Factory Fixer`、`Factory Approver`。`--team-name MyName` 得到 MyName Team 与 MyName 七岗；`--bot-prefix` 单独覆盖岗位前缀。例如：

```sh
factory install orca --team standard --team-name "Payments 工厂" --bot-prefix Payments
```

这会生成独立的项目团队，原生名称为 `Payments Coordinator`、`Payments Planner`、`Payments Tech Planner`、`Payments Builder`、`Payments Inspector`、`Payments Fixer`、`Payments Approver`，以 `Payments` 替换默认模板中的 `Factory`。首次安装只生成 Orca 团队计划，尚未注册的机器人报告 `pending`；普通安装不在 Orca 聊天里发卡，新机器人的注册走 `--setup`（或选用下文的可选发卡方式）。生效的实例保存在 `.factory/installs/orca.json`，旧的 `orcaBots` 映射被实例路由替代，不再生效。同一项目同时只有一个活动实例；同名但成员不同的群不修改，旧机器人保持不变。

执行 `factory workflow` 查看当前团队模板的阶段与岗位机器人映射。用 `factory bots --native` 核对原生身份与暂停状态，用 `factory bots` 核对托管技能和身份文件。

### 准备原生机器人

普通终端执行 `factory install orca --team-name MyName --setup` 即可开始，不需要已有机器人或聊天会话。加 `--dry-run` 只预览七岗名称、用途和群名，不访问 Orca。`--setup` 不与 `--takeover`、`--wait`、`--bots`、`--project-only` 共用。

- **新团队**　工厂先检查本机名单。在 macOS 上，若 Orca 辅助功能能识别本机的空白表单，工厂会预填名称和用途。机主选择 Agent 并点击 **Create bot**。锁屏或控件无法识别时，按终端提示从 **Bots → + → New bot → Start from scratch** 创建。终端会等待新的 ID，按 Ctrl+C 可退出。
- **同名机器人或中途退出**　尚未绑定的同名机器人会让引导停止。若要保留它们作为其他团队，请换用新前缀。若要使用这些机器人，请核对七个名称并补齐缺少的岗位，然后用相同的团队名和前缀执行 `factory install orca --team-name MyName --bots --wait`。`--bots --wait` 只等待七个原生机器人就绪；群聊未同步成群时命令退出码为 1，输出中的 `group.status` 为 `pending`，按 `group.next` 的提示重试。
- **可选的创建卡片**　已经有机器人时，可先安装项目文件，再从该机器人聊天中运行 `factory bots --offer --agent dsh`。这条命令会向机主发出七张创建卡片。加 `--dry-run` 可只做预检。若卡片已经发出，请先处理卡片，避免重复创建。

### 绑定、群同步与升级

`--setup` 和 `--bots --wait` 均会核对七个唯一 ID、安装技能，再尝试同步原生群。两者都保留原来的 `SOUL.md`。普通 `factory install orca` 可以升级已绑定实例并同步群。`--project-only` 跳过原生同步。

自动建群针对 macOS Orca 1.4.321，需要已解锁、授予辅助功能权限并显示 Bots 侧栏。使用 `factory group --dry-run` 通过 sqlite3 只读核对群名和七个成员 ID，手工建立群聊后先用它验证群名与成员。若群缺失，使用 `factory group` 补建，或在 Bots → + → New group 手动选择七个成员。若默认群名不存在，工厂会识别唯一一个仅包含相同七个本机 ID 的手工群，沿用实际群名并返回 `expectedName`。同名冲突或多个候选群会使同步停止。锁屏时自动建群不会点击界面：`factory group --wait` 只做只读探测，等待屏幕解锁后核验并至多创建一次，Ctrl+C 可停止等待；创建失败不重试，群状态不确定时先核对原生群再处理。

Orca 设置中的 Project 关联与项目安装记录相互独立：二者分别保存，改动任一方的关联不会自动改动另一方的记录。

仅在明确要替换机器人身份时使用 `--takeover`。它会将原 `SOUL.md` 备份到同目录的 `.<team>-factory-SOUL.<sha256>.bak`，保留 ID、群聊、模型和 `bot.json`。启动时若检测到同名机器人换了 ID，`factory bots --native` 会显示 `id-mismatch`，运行器在领取工单前停止。

多个团队可共存，每个项目一次启用一个实例。先停 watcher，使用 `--team-name` 和 `--bots --wait` 切回已注册的团队，然后重启。

### 原生群派单

启动前在项目根目录核对 `factory bots --native` 和 `factory group --dry-run`。确认各机器人有机主 Home、固定的群成员会话和所需的本机自动化权限。引擎只自动调度 `spec`、`tech`、`build`、`repair` 和 `review`。

| 岗位 ID | 职责 | 机器人（默认前缀） |
| --- | --- | --- |
| `spec` | 产品规划 | `Factory Planner` |
| `tech` | 技术规划 | `Factory Tech Planner` |
| `build`、`repair` | 开发与修复 | `Factory Builder`、`Factory Fixer` |
| `review` | 只读评审（只给证据） | `Factory Inspector` |
| `approve` | 按需汇总证据，不自动流转 | `Factory Approver` |

1. 工厂只让对应机器人的机主 Home 为自己的群席位安排一次性自动化（`--runs-in chat:<memberSessionId> --once`）。Home 不执行工单。Home 和自动化过程中禁止自行修改 SOUL、配置或记忆，禁止转派。
2. 原生群消息激活该岗位，指向本机临时任务文件。并行工单可能共享同一岗位会话，须逐次核对工单、轮次、岗位、权限与获派工作树。文件缺失时停止并报告。仅在该工作树执行，实际权限由 Orca 控制，只用于可信项目。
3. 岗位在群内直接给出最终回复，不 @ 其他成员，不复制知识库正文、临时任务内容或敏感资料。`review` 的回复只是证据，不决定流转；工厂读取本次群消息的回执。

排程失败、超时或回执不明时，先对照 `<state>/runs/<id>/<attempt>/room.jsonl`、Orca 原生自动化记录和原生群消息。确认旧排程不会再执行、机器人已停且工作树现场已核查，再决定是否重试，避免重复派单。

## 配置与权限

共享配置位于 `.factory/config.json`。本机路径和模型选择可写入被忽略的 `.factory/local.json`。本地配置按顶层键覆盖共享配置，覆盖 `knowledge` 时应提供完整数组。修改配置后重启常驻进程。

| 字段 | 初始值 | 用途 |
| --- | --- | --- |
| `team` / `baseBranch` | `standard` / 初始化时的分支 | 选择团队及本地合入分支 |
| `runner` / `runners` | `codex` / 未设置 | 默认运行器，以及按岗位覆盖的运行器 |
| `workspaceProvider` | 未设置 | 工作树提供方，可选 `orca` 或 `git` |
| `concurrency` / `maxRepairs` | 2 / 1 | 并行工单数 1–64，每单每次尝试的修复上限 0–50 |
| `pollMs` | 1000 | 常驻时的轮询间隔，单位毫秒 |
| `check` | `["npm","test"]` | 命令与参数数组，直接启动。候选及集成的静态检查通过后各执行一次 |
| `checkEnv` | `[]` | 额外允许检查进程继承的环境变量名 |
| `checkTimeoutMs` / `agentTimeoutMs` | 300000 / 1800000 | 分别限制一次检查和一次岗位执行的时间 |
| `protectedPaths` | `[".github/",".env*"]` | 按项目增加保护路径。引擎始终保护 `.factory/` 和 `.gitmodules`，并拦截删除与类型变更 |
| `docs` | `{"languages":["en"],"primary":"en"}` | [文档语言](#文档语言)与译本配对 |
| `merge` | `{"mode":"risk-based","maxDiffLines":400,"humanPaths":[".github/","package.json","package-lock.json","migrations/"]}` | 合并门禁，见[合并门禁与人工批准](#合并门禁与人工批准) |
| `delivery` | `{"mode":"local"}` | 集成后的交付方式，见[交付方式](#交付方式) |

检查进程默认只继承已有的 `PATH`、`HOME`、`TMPDIR`、`TMP`、`TEMP`、`LANG`、`LC_ALL`、`LC_CTYPE`、`SystemRoot`、`USERPROFILE` 和 `PATHEXT`。测试依赖 Java 时可追加 `"checkEnv": ["JAVA_HOME"]`。白名单只约束检查命令，岗位进程仍继承启动环境。

**信任边界是本机操作系统账户和执行环境。** 即使启用全人工审批，`check` 也可能在批准前运行候选工作树中的脚本和代码。工作树只隔离 Git 文件，终端确认和工作进程标记无法防范同一账户下的恶意进程。仅在可信项目运行，隔离敏感凭证。用 `protectedPaths` 保护关键测试、脚本和配置，或由可信的外部程序执行独立检查。

### 合并门禁与人工批准

`review` 在候选检查通过后只读评审。`Factory Approver` 保留岗位 ID `approve`，仅供人工按需整理证据。任何模型回复都不能触发返修、放行或拦截。只有候选机器检查不通过且仍有额度才触发 `repair`。机器人不得执行 `factory approve` 或 `factory reject`、读写审批凭证、修改工单状态或自身规则。

`.factory/config.json` 顶层 `merge` 对象决定哪些候选自动进入合并队列：

```json
{
  "team": "standard",
  "merge": {
    "mode": "risk-based",
    "maxDiffLines": 400,
    "humanPaths": [".github/", "package.json", "package-lock.json", "migrations/"]
  }
}
```

- `risk-based`（默认）在命中 `humanPaths` 或增删行数之和严格大于 `maxDiffLines` 时转人工。`manual` 全部转人工，`auto` 跳过上述路径和行数阈值。
- 含二进制等无法统计行数的差异，或以 `factory add ... --require-human` 创建的工单，在任何模式下都转人工。标题和正文不改变策略。
- `humanPaths` 使用仓库相对路径，文件精确匹配，以 `/` 结尾的目录按前缀匹配，不支持通配符。`humanPaths` 与 `protectedPaths` 均按 Unicode NFC 规范化并忽略大小写。
- 保护规则优先。例如默认 `.github/` 同时出现在两张清单中，改动会直接进入 `held`。删除、文件类型变更或受保护路径改动都不能用人工批准放行。

待审工单不占开发并发槽位。请在项目根目录按以下步骤处理。

1. 执行 `factory status`，在 JSON 中找到对应 `id` 且 `state` 为 `needs-human` 的工单。记录 `attempt`、`base`、完整 `head` 和 `merge.reasons`。请使用工单的候选 `head`，不要用当前检出分支的 HEAD。
2. 将实际提交代入 `git diff <base> <head>`，亲自核对范围与风险。打开 `<state>/runs/<id>/<attempt>/policy.json`，按其中的 `round` 查阅同目录下 `<round>-check.json` 和 `<round>-review.json`，逐项核实验收条件、检查结果与评审疑点。CLI 不会代替人判断内容是否正确。
3. 在本机交互终端选择上方清单中的 `factory approve` 或 `factory reject`，指定 `--head`（完整 40 或 64 位小写提交 ID）及 `--reason`（非空单行理由，最多 2000 字符）。按提示逐字回输动作、工单 ID 和提交前 12 位，例如 `approve T-1 0123456789ab`。其他输入取消。标准输入和标准错误都须连接 TTY。Web 看板只读，Orca 安装用的 `--approve` 指纹与工单无关。
4. 批准时引擎核验本次尝试、候选分支、检查与评审记录摘要及配置。通过后进入 `merge-queued`，由 `factory run` 或常驻进程串行集成。拒绝则进入 `rejected`。人工决定在该次尝试的 `human.json` 留档，包含本机用户名、动作、提交、理由和时间，理由中不要填写秘密。

引擎在最新基线的独立工作树合并，再核对风险和保护规则、执行集成检查、复核基线与入队依据。通过后按 `delivery.mode` 决定去向：`local` 只快进本地分支；`pull-request` 不直接快进本地分支，而是进入 `pr-ready`，见[交付方式](#交付方式)。

### 审批建议

审批建议给出变更需要专家复核的概率（0 到 1）。它不能批准或否决工单、改变排队顺序、触发合并或替代人工确认。

本仓库按下例手动请求建议。顶层 `approval` 对象可在 `.factory/config.json` 或 `.factory/local.json` 中设置。未配置时，工厂不会请求建议。

```json
{
  "approval": { "provider": "decisionsApi", "model": "typesafe/jev-1.13", "auto": false }
}
```

操作员只能对处于 `needs-human` 的工单执行 `factory advise T-1`。设为 `"auto": true` 后，引擎还会在候选进入 `needs-human` 前请求一次建议。**请求可能计费。**

| 提供商 | 模型 | 密钥环境变量 | 接口 |
| --- | --- | --- | --- |
| `decisionsApi` | `typesafe/jev-1.13` | `DECISIONS_API_KEY` | `POST https://decisions-api.dev/v1/systemone` |
| `systemOne`（兼容旧配置） | `jev` | `SYSTEM_ONE_API_KEY` | `POST https://system-one.dev/v1/systemone` |

启动前用密钥管理器注入所选提供商的密钥。不要把密钥写入项目文件、命令历史或机器人提示词。工厂不会把密钥交给机器人，不混用密钥，也不回退到其他提供商。

工厂只发送模型名、固定问题、变更行数和文件数、二进制与风险标记、检查是否通过及人工确认方式。源码、路径、工单内容与评审原文均留在本地。

模型须支持 `noul`。各提供商的响应格式不同。

- [Decisions API](https://decisions-api.dev/docs) 要求 `code` 为数值 `0`。工厂从 `data.result.model` 读取模型名，从 `data.result.answers.escalate.noul` 读取概率，详见[快速入门](https://decisions-api.dev/docs/quickstart?model=typesafe%2Fjev-1.13)。
- [System One](https://docs.system-one.dev/en/docs/api) 直接在根对象返回 `model` 和 `answers.escalate.noul`。

只读看板显示建议。每次尝试的回执写入 `<state>/runs/<id>/<attempt>/approval-advice.json`，仍可读取旧的 `system-one.json`。候选、策略摘要、提供商和请求模型均相同时，工厂复用成功回执。

- **成功** — 回执分别显示请求模型（`requestedModel`）和服务实际返回的模型名（`model`）。两者不同时，`status` 仍为 `ok`，但不能据此确认服务使用了请求的版本。
- **失败** — 缺少密钥、超时、服务报错或响应无效时，`status` 为 `unavailable`。工单仍待人工确认，可手动重试。

例如，本次验收请求 `typesafe/jev-1.13`，服务返回 `typesafe/jev-1.13-20260917`。版本后缀以每次响应为准。

### 交付方式

`.factory/config.json` 顶层 `delivery` 对象决定集成检查通过后如何交付。默认 `{"mode":"local"}`：只快进本地基线分支，永不自动推送。工厂自身仓库显式开启 `pull-request`：

```json
{
  "team": "standard",
  "delivery": { "mode": "pull-request", "autoMerge": true }
}
```

`pull-request` 下禁止直接快进，即使 `merge.mode` 为 `auto` 或候选已经人工批准也一样。集成检查通过后进入 `pr-ready`，原始候选提交保持不变，本地基线不动。

`pull-request` 模式以 GitHub 为唯一发布目标，本机不得把该项目覆盖为 `local`，也不得改换基线：
- 远端 `origin` 必须是唯一的 GitHub 仓库地址，使用 HTTPS 或 SSH，且 fetch 与 push 指向同一仓库；本机 `gh` 须已登录。
- 工厂不会检测仓库私有内容，也不会自动把分离的私有仓库接到公共上游。操作员先核对发布目标与 `git` 署名，再执行 `factory pr open <ID>`。

1. 可信操作员在项目根目录执行 `factory pr open <ID>`，上传该工单的独立分支并创建或复用一个完全匹配的 PR，随后进入 `pr-open`。上传的只有原始候选（返修后的单一最终提交）及其已有历史，不推送临时集成提交。
2. 多个待交付候选可以基于同一个基线，未合入的候选互不叠加。若远端基线已经前进，先在本地执行 `git pull --ff-only`，再重试 `factory pr open <ID>` 会让工单回到 `merge-queued`，随后用 `factory run` 按最新基线重新集成，完成后再次执行 `factory pr open <ID>`。
3. 打开 PR 后基线仍可能继续变化。建议在 GitHub 启用规则集，要求通过 PR 和最新基线上的 CI 检查。工单绑定原候选 SHA，请勿点击 GitHub 的 “Update branch”、追加提交或变基。需要重新集成时，在候选 SHA 仍匹配时关闭旧 PR，执行 `factory pr sync <ID>` 将其标为 `rejected`，再从新基线创建新工单。若候选 SHA 已变，核验会中止，依赖继续阻塞，须由维护者核对远端历史。
4. GitHub 上的评审与合并独立完成，不等同于本地的 `factory approve`。仅符合下方自动合并规则的 PR 可由工厂合并。
5. PR 合并后在本地执行 `git pull --ff-only`，再执行 `factory pr sync <ID>`。命令核对 PR 头 SHA，并要求 GitHub 返回的合并结果 SHA 已在本地基线中，两者无需相等，同时核对目标分支与合并状态；全部满足才把工单标为 `merged`，依赖它的工单才会继续。PR 已关闭但未合并时转为 `rejected`；尚未合并时不会释放依赖。

GitHub 仓库的 `origin` 是唯一发布目标；本地 `approve`/`reject` 只决定候选能否进入 `merge-queued`，不触发推送或 PR。本工厂仓库发版时，只允许给已合入 `main` 的 PR 合并结果打对应版本标签，`release` 会验证这种关联。

#### 低风险 PR 自动合并

本项目在 `delivery` 中启用 `"autoMerge": true`，其他项目默认关闭。仅适用于 `pull-request`。本地配置不能单独打开自动合并，也不能在自动合并开启时弱化检查、保护路径、文档语言或合并策略。

操作员执行 `factory pr open <ID>` 后，引擎尝试合并无需人工确认的工单。`factory run` 在空闲时再次检查，`factory run --watch` 空闲时对同一工单最多每分钟检查一次。曾要求人工确认的候选即使已在本地获批，仍需在 GitHub 上人工合并。外部创建的 PR 不受工单调度器管理。

自动合并要求同仓库、同候选提交、基线未移动、非草稿且可合并。GitHub 生效的规则集必须强制 PR 和最新基线检查，无绕过者、无额外审批要求，每个必需检查都须由指定应用成功完成。检查未结束、证据缺失或无法确认时保留 `pr-open`。远端成功后仍须同步本地基线并执行 `factory pr sync <ID>`。

### 文档语言

`factory init` 为新项目设置英文单语。旧项目省略 `docs` 时也只用英文。工厂仓库以中文为主文，英语为附属语言。对话语言、运行器和列表顺序不决定主语言。

在 `.factory/config.json` 中设置顶层 `docs` 对象。下表给出该对象的完整取值。在 `.factory/local.json` 覆盖时也要给出整个对象。

| 目标 | `docs` 值 | 主文与译本 |
|---|---|---|
| 仅中文 | `{"languages":["zh"],"primary":"zh"}` | 中文 `guide.md` |
| 英文主文 | `{"languages":["en","zh"],"primary":"en"}` | 英文 `guide.md`，中文 `guide.zh.md` |
| 中文主文 | `{"languages":["en","zh"],"primary":"zh"}` | 中文 `guide.md`，英文 `guide.en.md` |
| 增加法语 | `{"languages":["en","zh","fr"],"primary":"zh"}` | 中文 `guide.md`，英文 `guide.en.md`，法文 `guide.fr.md` |

`languages` 必须是非空列表。标签转为小写后不能重复，`primary` 必须在列表中。主文不带语言后缀。每个译本都从主文翻译，使用同目录的 `X.<language>.md`。切换主语言前先安排主文与译本的迁移和入链修复。修改配置不会翻译、重命名或删除已有文件。

#### 检查配对

在项目根目录运行 `factory docs check`。命令只读，无需 `--dry-run`。输出 JSON 中的 `policy` 是生效配置，`files` 是检查到的文件数，`ok` 是检查结果。配对失败时退出码为 1，按 `issues` 中的路径和消息修复后重试。配置无效时先修正配置。

- **全量检查**覆盖根 `README.md`、`docs/` 及 `.agents/notes/` 下 `proposed/`、`implemented/`、`rejected/` 中的 Markdown。跳过 `AGENTS.md`、归档和临时证据。启用新语言会显示已有主文缺少的译本。
- **文件名**使用大写 `README`、小写 `.md` 和小写语言后缀。检查器识别配置中的语言及 `en`、`zh`。全量检查忽略已有的主语言后缀文件或未启用的英中译本。工单新增或修改这些文件时会报错。
- **工单检查**在候选和集成阶段读取本次变更涉及的 Git 版本及配对文件。`--kind readme` 还检查本次改动的子目录 README。主文有实质改动时，需在同一工单同步所有启用的译本。比较改动时忽略空行和行尾空白，不能只在译文末尾加空格来通过检查。允许单独修正译文。检查失败时先处理阶段记录里的 `docs.issues`，本轮项目检查不会执行。
- **验证边界**包括主文与译本是否齐全、内容是否为空，以及常见 Markdown 标题层级、列表类型和数量、表格形状、代码和链接是否对应。检查器不判断实际写作语言。独立评审者核实事实、术语、翻译语义、链接可达性和锚点，但只给证据和建议，不决定流转。

#### 笔记流转与引用

`factory docs init --dry-run` 预览缺失路径。去掉预演参数会补齐四个状态目录，每个状态下分六类，保留已有文件。内置英文与中文模板，需要自行撰写的语言列在 `unsupported` 中。更换主语言前请先迁移已有文档。

`factory docs check` 还会报告 `notes`、`archives` 和 `references`，计数可能重叠。它检查笔记路径与状态、归档完整性和[本地引用](documentation.md)。用完整基线提交运行 `factory docs check --base <sha>` 可识别未同步的译文和历史记录改写。CI 使用 PR 基线或主分支上一次提交。含义和事实归属仍需独立审查。

在维护分支上整组移动提案和译文，更新章节并修复入链。已提交且不再指导工作的决策，先用主文相对于仓库根目录的路径执行 `factory docs archive <path> --dry-run`，核实后去掉预演参数。命令写入归档日期、整组移动并将摘要记入 `.agents/notes/archive-lock.json`。所有改动放在同一份 PR。工人不能运行归档命令，普通工单门禁仍禁止删除文件。

### 运行器选择

`runner` 指定默认运行器，可取 `codex`、`dsh`、`orca` 或 `command`。`runners` 按岗位覆盖默认值。示例：

```json
{
  "runner": "codex",
  "runners": { "spec": "dsh", "repair": "dsh" },
  "dshPatches": { "spec": "spec.patch.yaml", "repair": "repair.patch.yaml" }
}
```

`dsh` runner 默认使用用户本机的 DSH 默认模型，发行包不再内置模型补丁。`dshPatches` 是可选的逐岗补丁路径，相对项目根目录解析，不配置时沿用用户默认模型。`workspaceProvider` 可选 `orca` 或 `git`，默认 `runner` 为 `orca` 时使用 `orca worktree`，其余 headless runner 使用 `git worktree`。

四个规格阶段均为只读，包括 `spec-fix`。运行器收到的提示词首行含 `FACTORY_SPEC_PHASE` 与 `TYPE`，按提示中的 JSON 协议响应。以下写权限仅适用于代码交付阶段。

Codex 和 DSH 对 `spec`、`review`、`approve` 使用只读权限，对 `build`、`repair` 使用工作区写权限。接入其他 agent 时可配置 `"runner": "command"` 和 `"command": ["my-agent", "--stdio"]`。程序从 stdin 读取提示词，在 stdout 返回最终结果，自行落实 `FACTORY_PERMISSION` 权限，按 `FACTORY_ROLE` 区分岗位。`review` 返回的证据文本不是裁定，`PASS`、`FAIL` 或其他模型文字都不触发流转。

## 产品与架构知识库示例

`factory context "query"` 只读取本机文件并打印有来源的摘要和缺口，不调用模型。`factory run` 会按工单标题与正文检索。每个 `root` 均可能扫描入口以外的相关 Markdown，请把根目录限制在获准使用的资料范围内。

以下为可选的通用产品和架构知识库示例，适用于任意项目。L0 为跨系统总览，L1 为子系统边界，L2 为实现细节，未建成的层级可保持 `required: false` 或不登记。

```json
{
  "knowledge": [
    { "kind": "product", "root": "docs/product", "entry": "index.md", "required": true },
    { "kind": "architecture", "root": "docs/architecture", "entry": "README.md", "required": true },
    { "kind": "architecture", "root": "docs/architecture/modules", "entry": "README.md", "required": false }
  ]
}
```

产品库记录需求、范围和验收边界，架构库分别维护总览与模块资料。`root` 使用绝对路径或相对目标项目的路径，`entry` 使用库内相对 Markdown 路径，避开符号链接和 `..`。`required: true` 的入口缺失、不可读或为空时会阻止 `run` 启动，每个岗位执行前也会复查。入口可用不代表内容完整，先用 `factory context` 检查实际引用。请只接入获准使用的资料。

## 持续运行与恢复

启动前确认工作树干净、当前分支与 `baseBranch` 一致，且没有未完成的合并或变基。每个项目仅运行一个协调器。

```sh
factory run --watch
```

在同一项目的另一终端查看进度。

```sh
factory status
factory web --port 4317
```

看板仅监听 `127.0.0.1`，端口设为 `0` 可自动分配。`/` 为页面，`/api/board` 为只读 JSON。看板隐藏正文和原始日志，但会显示标题，勿在工单中放入凭证。两个前台进程可分别用 Ctrl+C 停止。

一次性 `factory run` 处理当前可执行工单后退出。有 `held`、`failed` 或 `needs-human` 时退出码为 1，单有 `rejected`、`pr-ready` 或 `pr-open` 不导致非零退出（`pr-ready`/`pr-open` 只提示下一步）。收到 SIGINT 或 SIGTERM 时分别为 130 或 143。`--after` 只能引用已入队的工单，多个 ID 用逗号分隔。依赖未合入的任务保持 `queued`。

| 状态 | 恢复方法 |
| --- | --- |
| `needs-clarification` | 执行 `factory spec show ID`，按[逐题澄清流程](specification.md)回答当前问题 |
| `needs-human` | 按[人工确认步骤](#合并门禁与人工批准)处理。重启后仍须等待人工决定 |
| `merge-queued` | 保持 `--watch` 或重启 `factory run`。引擎复核已记录的入队依据，已批准的候选无需重复批准 |
| `pr-ready` | `delivery.mode` 为 `pull-request` 且集成检查已通过，等待操作员在终端执行 `factory pr open <ID>`。重启不改变状态，基线保持不动。远端基线前进时先 `git pull --ff-only`，再重试 `factory pr open <ID>` 回到 `merge-queued` 用 `factory run` 重新集成 |
| `pr-open` | PR 已创建或复用，等待 GitHub 审查合并。合并后在本地 `git pull --ff-only` 并执行 `factory pr sync <ID>`；未合并时依赖不释放，PR 被关闭且未合并时转为 `rejected` |
| `rejected` | 终态，不自动重跑，也不能 `retry`。仍需交付时用新 ID 建单，并检查依赖旧工单的任务 |
| `held` | 核查保护路径、修复预算、候选证据、基线变化或集成冲突，解决原因后再重试 |
| `failed` | 检查运行器、超时或必需资料。查看 `<state>/runs/<id>/<attempt>/` 的阶段证据 |
| 异常退出后遗留的 `running` | 重启协调器时核对已记录的集成提交。已合入则记为 `merged`，否则记为 `failed`，不会自动重放 |

`NO_CHANGES` 会让工单进入 `held`。若实现为空，检查获派目录、目标文件和忽略规则。若修复为空或撤销了全部交付，核对上一轮候选和检查反馈。引擎保留现场与已有候选，不创建空提交。

队列保存在 SQLite 中，旧项目迁移前沿用 `.factory/state/queue/`。确认旧进程退出后再启动，不要手动删锁或改写状态。`--watch` 退出时，待审或已入队的开发工作树可能保留。重启能恢复队列，但不会自动接管和清理旧工作树。对照该次尝试的 `workspaces.jsonl` 和 `git worktree list` 或 Orca 工作树列表，确认候选已处理、无进程使用、无需保留现场后再由原提供方清理。

`factory retry GW-1` 只适用于 `held` 或 `failed`。它会发起新尝试，在新的分支和工作树重新开发，不能沿用旧批准。

## 自动化交付工单

`factory add <id> <title> <body> --kind skill|mcp|readme` 登记按工件验收的工单类型；省略 `--kind` 即 `software`。类型只影响交付要求和静态证据检查，阶段、权限、检查流程与合并门禁不变。可用示例、证据要求和复核要点见 [复盘与演进](evolution.md#生产力分支与文档交付)。

按需读取岗位手册。安装目录为 `.factory/tools/<platform>/skills/<name>/SKILL.md`，缺失时回退到 CLI 随包的技能。完整清单见 [共享技能定义](../src/shared-skills.mjs)。

## 复盘与扩展

`factory retro` 输出报告，`factory retro --write` 生成 `.agents/notes/factory/` 下的复盘草稿。审核并提交新文件，避免下一批工单因工作树不干净而暂停。改进建议另开工单，独立复核后再将长期结论归入 `docs/`，详见[复盘与演进](evolution.md)。

新增团队可参照 `teams/standard.json` 编写团队定义，保留协调员和六个模型岗位。在工厂仓库执行 `factory build --team billing` 构建示例团队 billing，随后在目标仓库执行 `factory install codex --team billing` 和 `factory init --team billing --runner codex`。已有项目需显式修改配置中的 `team`。
