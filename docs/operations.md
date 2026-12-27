# 软件工厂运行手册

以下命令在目标项目的 Git 根目录执行。默认使用 `standard` 团队，岗位和默认机器人名称以 `src/contract.mjs` 与 `teams/standard.json` 为准。首次接入和提交步骤见 [README](../README.md)。

## 构建与安装

```sh
factory build [orca|codex|dsh] [--team 团队] [--out 路径]
factory install <orca|codex|dsh> [--dry-run] [--team 团队] [--bots] [--takeover]
factory install orca [--team 模板] [--team-name "显示名"] [--bot-prefix 前缀] [--project-only] [--dry-run]
factory install orca --team-name MyName --setup [--dry-run]
factory install orca --bots --wait
factory group [--dry-run | --wait]
factory install dsh [--profile 名称 | --project-only] [--dry-run] [--team 团队]
factory install codex --activate
factory install orca --activate [--approve 指纹]
factory update agents [orca|codex|dsh] [--dry-run] [--latest]
factory update agents orca [--team-name 名称] [--bot-prefix 前缀]
factory update agents codex [--activate]
factory init --runner <orca|codex|dsh> [--team 团队]
factory workflow [--team 团队]
factory bots [--native]
factory bots --offer [--agent dsh] [--dry-run]
```

核心 CLI `factory` 只在工厂源码和 `npm pack` 生成的发行包里。`factory build` 根据 `teams/<团队>.json` 渲染原生插件包，默认构建 `orca`、`codex`、`dsh` 全部平台到当前目录的 `dist/`，可只构建一个平台，并用 `--out` 指定输出目录。`dist/<平台>` 只是原生插件包，不含 `src/` 与 `bin/`，不能自举运行，各平台插件都复用 PATH 中的 `factory` CLI。

`factory install` 先在临时目录构建目标平台，再安装到目标项目，不改动任何 `dist/`。平台包位于 `.factory/tools/<平台>/`，项目技能入口 `.agents/skills/<team>-factory-<平台>/SKILL.md`，安装记录位于 `.factory/installs/<平台>.json`。多个平台可共存。先用 `--dry-run` 预览。安装器保留项目已有的非托管 `AGENTS.md`、`orca.yaml` 与 `.agents/plugins/marketplace.json`，拒绝覆盖本地改过的托管文件。升级适配时重跑对应安装命令。

`standard` 团队包含协调员和五个模型岗位。协调员 `coordinator` 默认名 `Factory Coordinator`，只操作队列，不进入自动执行序列。模型岗位按流程顺序为 `spec`、`build`、`review`、`repair`、`approve`，默认名称分别是 `Factory Planner`、`Factory Builder`、`Factory Inspector`、`Factory Fixer`、`Factory Approver`，均来自 `src/contract.mjs` 的 `botMap`。`spec`、`review`、`approve` 只读，`build`、`repair` 具有工作区写权限。评审末行输出 `PASS` 或 `FAIL`，审批末行输出 `MERGE` 或 `HOLD`。

| 平台 | 项目内安装内容 |
| --- | --- |
| `orca` | 项目级 `orca.yaml`、`.factory/tools/orca/bots/<role>/SOUL.md` 与 `SKILL.md` 六份岗位定义、原生侧栏 `orca-plugin.json` 与 `panel/index.html` |
| `codex` | `.codex/agents/` 下六个岗位 TOML，项目 `.agents/plugins/marketplace.json`（已存在则保留），`.factory/tools/codex/` 下 `plugin.json`、`.codex-plugin/plugin.json` 和 `skills/` |
| `dsh` | `.factory/tools/dsh/` 下 `package.json`、`cordis.patch.yml` 与 `skills/<team>-dsh-<role>/`，不写入 `.agents/skills/` 下的六个岗位技能 |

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
- **DSH** 原地更新 `.factory/tools/dsh/`，保留已有 profile 的链接和登记。不会重启 DSH，下次启动时加载新技能。

### 平台原生启用

Codex 和 Orca 默认写入项目文件。如需同时调用本机的插件管理器，使用 `factory install codex --activate` 或 `factory install orca --activate`。Codex 将项目登记为本地市场并安装插件。Orca 如果要求审批，请核对来源、权限和内容，用它提供的指纹执行 `factory install orca --activate --approve <指纹>`。插件内容变化时旧指纹会失效。

`factory install dsh` 默认把 `.factory/tools/dsh` 项目包通过 `dsh plugin --profile web add link:<项目/.factory/tools/dsh>` 原生注册到 DSH 的 `web` profile。该步骤需要本机 `dsh` 命令，可能触发 profile 重启，`.factory/tools/dsh` 目录须保留。同名包重装时链接到当前项目。可用 `--profile headless` 注册到其他 profile，`--project-only` 只安装项目包不调用 DSH，`--dry-run` 不调用 DSH。`factory install dsh` 的注册确认失败时项目文件已安装，修复后重试即可。

`factory install codex` 生成的 `.factory/tools/codex` 是 Codex 原生插件目录，用户在 Codex 原生插件市场中选择启用。

`factory install orca` 生成原生侧栏 `orca-plugin.json` 与 `panel/index.html`。安装后在项目运行 `orca plugin install ./.factory/tools/orca`，批准指纹后启用静态岗位与流程侧栏。侧栏只展示岗位与流程参考，实时看板使用 `factory web`。

<a id="orca-run"></a>
## 用 Orca 执行工单

`factory install orca` 生成项目版 Orca 配置、六份岗位定义与原生侧栏。六个岗位的 `SOUL.md` 和 `SKILL.md` 位于 `.factory/tools/orca/bots/<role>/`，项目级 `orca.yaml` 提供启动命令，`orca-plugin.json` 提供静态侧栏。安装默认只在项目内写入，不需要预建原生 bot，也不改 `HOME`。

在普通终端运行 `factory run --watch` 即可。执行队列的是独立的 `factory run` 进程。默认运行器由 `runner` 指定，`runners` 可按岗位覆盖。任何岗位使用 `orca` 都要求已命名的活动实例、六个不同的已绑定机器人 ID 和对应的本机原生群。核验失败时不会领取工单，也不会改走私聊。

### 项目团队实例

`--team` 选择团队模板，`--team-name` 设置实例的显示名，`--bot-prefix` 设置实例的原生机器人名前缀。三者分开：`--team` 只是模板，另外两个决定本项目的原生名称。默认团队为 Factory Team，六个岗位为 `Factory Coordinator`、`Factory Planner`、`Factory Builder`、`Factory Inspector`、`Factory Fixer`、`Factory Approver`。`--team-name MyName` 得到 MyName Team 与 MyName 六岗；`--bot-prefix` 单独覆盖岗位前缀。例如：

```sh
factory install orca --team standard --team-name "Payments 工厂" --bot-prefix Payments
```

这会生成独立的项目团队，原生名称为 `Payments Coordinator`、`Payments Planner`、`Payments Builder`、`Payments Inspector`、`Payments Fixer`、`Payments Approver`，以 `Payments` 替换默认模板中的 `Factory`。首次安装只生成 Orca 团队计划，尚未注册的机器人报告 `pending`；普通安装不在 Orca 聊天里发卡，新机器人的注册走 `--setup`（或选用下文的可选发卡方式）。生效的实例保存在 `.factory/installs/orca.json`，旧的 `orcaBots` 映射被实例路由替代，不再生效。同一项目同时只有一个活动实例；同名但成员不同的群不修改，旧机器人保持不变。

执行 `factory workflow` 查看当前团队模板的阶段与岗位机器人映射。用 `factory bots --native` 核对原生身份与暂停状态，用 `factory bots` 核对托管技能和身份文件。

### 准备原生机器人

普通终端执行 `factory install orca --team-name MyName --setup` 即可开始，不需要已有机器人或聊天会话。加 `--dry-run` 只预览六岗名称、用途和群名，不访问 Orca。`--setup` 不与 `--takeover`、`--wait`、`--bots`、`--project-only` 共用。

- **新团队**　工厂先检查本机名单。在 macOS 上，若 Orca 辅助功能能识别本机的空白表单，工厂会预填名称和用途。机主选择 Agent 并点击 **Create bot**。锁屏或控件无法识别时，按终端提示从 **Bots → + → New bot → Start from scratch** 创建。终端会等待新的 ID，按 Ctrl+C 可退出。
- **同名机器人或中途退出**　尚未绑定的同名机器人会让引导停止。若要保留它们作为其他团队，请换用新前缀。若要使用这些机器人，请核对六个名称并补齐缺少的岗位，然后用相同的团队名和前缀执行 `factory install orca --team-name MyName --bots --wait`。`--bots --wait` 只等待六个原生机器人就绪；群聊未同步成群时命令退出码为 1，输出中的 `group.status` 为 `pending`，按 `group.next` 的提示重试。
- **可选的创建卡片**　已经有机器人时，可先安装项目文件，再从该机器人聊天中运行 `factory bots --offer --agent dsh`。这条命令会向机主发出六张创建卡片。加 `--dry-run` 可只做预检。若卡片已经发出，请先处理卡片，避免重复创建。

### 绑定、群同步与升级

`--setup` 和 `--bots --wait` 均会核对六个唯一 ID、安装技能，再尝试同步原生群。两者都保留原来的 `SOUL.md`。普通 `factory install orca` 可以升级已绑定实例并同步群。`--project-only` 跳过原生同步。

自动建群针对 macOS Orca 1.4.321，需要已解锁、授予辅助功能权限并显示 Bots 侧栏。使用 `factory group --dry-run` 通过 sqlite3 只读核对群名和六个成员 ID，手工建立群聊后先用它验证群名与成员。若群缺失，使用 `factory group` 补建，或在 Bots → + → New group 手动选择六个成员。若默认群名不存在，工厂会识别唯一一个仅包含相同六个本机 ID 的手工群，沿用实际群名并返回 `expectedName`。同名冲突或多个候选群会使同步停止。锁屏时自动建群不会点击界面：`factory group --wait` 只做只读探测，等待屏幕解锁后核验并至多创建一次，Ctrl+C 可停止等待；创建失败不重试，群状态不确定时先核对原生群再处理。

Orca 设置中的 Project 关联与项目安装记录相互独立：二者分别保存，改动任一方的关联不会自动改动另一方的记录。

仅在明确要替换机器人身份时使用 `--takeover`。它会将原 `SOUL.md` 备份到同目录的 `.<team>-factory-SOUL.<sha256>.bak`，保留 ID、群聊、模型和 `bot.json`。启动时若检测到同名机器人换了 ID，`factory bots --native` 会显示 `id-mismatch`，运行器在领取工单前停止。

多个团队可共存，每个项目一次启用一个实例。先停 watcher，使用 `--team-name` 和 `--bots --wait` 切回已注册的团队，然后重启。

### 原生群派单

启动前在项目根目录核对 `factory bots --native` 和 `factory group --dry-run`。确认每个执行岗位的机器人有机主 Home、对应群席位和可用的本机自动化权限。协调员只操作队列，五个执行岗位各用一个机器人的固定群成员会话。

| 阶段 | 岗位名称 | 机器人（默认前缀） |
| --- | --- | --- |
| `spec` | 规格 | `Factory Planner` |
| `build`、`repair` | 开发与修复 | `Factory Builder`、`Factory Fixer` |
| `review` | 独立评审 | `Factory Inspector` |
| `approve` | 审批 | `Factory Approver` |

1. 工厂只让对应机器人的机主 Home 为自己的群席位安排一次性自动化（`--runs-in chat:<memberSessionId> --once`）。Home 不执行工单。Home 和自动化过程中禁止自行修改 SOUL、配置或记忆，禁止转派。
2. 原生群消息激活该岗位，指向本机临时任务文件。并行工单可能共享同一岗位会话，须逐次核对工单、轮次、岗位、权限与获派工作树。文件缺失时停止并报告。仅在该工作树执行，实际权限由 Orca 控制，只用于可信项目。
3. 岗位在群内直接给出最终回复，不 @ 其他成员，不复制知识库正文、临时任务内容或敏感资料。`review` 末行单独给出 `PASS` 或 `FAIL`，`approve` 末行单独给出 `MERGE` 或 `HOLD`。工厂读取本次群消息的回执。

排程失败、超时或回执不明时，先对照 `.factory/state/runs/<id>/<attempt>/room.jsonl`、Orca 原生自动化记录和原生群消息。确认旧排程不会再执行、机器人已停且工作树现场已核查，再决定是否重试，避免重复派单。

## 配置与权限

共享配置位于 `.factory/config.json`。本机路径和模型选择可写入被忽略的 `.factory/local.json`。本地配置按顶层键覆盖共享配置，覆盖 `knowledge` 时应提供完整数组。修改配置后重启常驻进程。

| 字段 | 初始值 | 用途 |
| --- | --- | --- |
| `team` / `baseBranch` | `standard` / 初始化时的分支 | 选择团队及本地合入分支 |
| `runner` / `runners` | `codex` / 未设置 | 默认运行器，以及按岗位覆盖的运行器 |
| `workspaceProvider` | 未设置 | 工作树提供方，可选 `orca` 或 `git` |
| `concurrency` / `maxRepairs` | 2 / 1 | 并行工单数 1–64，每单每次尝试的修复上限 0–50 |
| `pollMs` | 1000 | 常驻时的轮询间隔，单位毫秒 |
| `check` | `["npm","test"]` | 检查命令与参数数组，不经 shell 拼接，评审前及集成后各执行一次 |
| `checkEnv` | `[]` | 额外允许检查进程继承的环境变量名 |
| `checkTimeoutMs` / `agentTimeoutMs` | 300000 / 1800000 | 分别限制一次检查和一次岗位执行的时间 |
| `protectedPaths` | `[".github/",".env*"]` | 按项目增加保护路径。引擎始终保护 `.factory/` 和 `.gitmodules`，并拦截删除与类型变更 |
| `docs` | `{"languages":["en"],"primary":"en"}` | [文档语言](#文档语言)与译本配对 |

检查进程默认只继承已有的 `PATH`、`HOME`、`TMPDIR`、`TMP`、`TEMP`、`LANG`、`LC_ALL`、`LC_CTYPE`、`SystemRoot`、`USERPROFILE` 和 `PATHEXT`。例如测试依赖 Java 时可追加 `"checkEnv": ["JAVA_HOME"]`。白名单只约束检查命令，岗位进程仍继承启动环境。工作树提供 Git 隔离，检查脚本仍可访问本机文件。只在可信项目运行，凭证交由运行器管理。

### 文档语言

`factory init` 为新项目设置英文单语。旧项目省略 `docs` 时也只用英文。工厂仓库自身显式选择中文。对话语言、运行器和列表顺序不决定主语言。

在 `.factory/config.json` 中设置顶层 `docs` 对象。下表给出该对象的完整取值。在 `.factory/local.json` 覆盖时也要给出整个对象。

| 目标 | `docs` 值 | 主文与译本 |
|---|---|---|
| 仅中文 | `{"languages":["zh"],"primary":"zh"}` | 中文 `guide.md` |
| 英文主文 | `{"languages":["en","zh"],"primary":"en"}` | 英文 `guide.md`，中文 `guide.zh.md` |
| 中文主文 | `{"languages":["en","zh"],"primary":"zh"}` | 中文 `guide.md`，英文 `guide.en.md` |
| 增加法语 | `{"languages":["en","zh","fr"],"primary":"zh"}` | 中文 `guide.md`，英文 `guide.en.md`，法文 `guide.fr.md` |

`languages` 必须是非空列表。标签转为小写后不能重复，`primary` 必须在列表中。主文不带语言后缀。每个译本都从主文翻译，使用同目录的 `X.<语言>.md`。切换主语言前先安排主文与译本的迁移和入链修复。修改配置不会翻译、重命名或删除已有文件。

#### 检查配对

在项目根目录运行 `factory docs check`。命令只读，无需 `--dry-run`。输出 JSON 中的 `policy` 是生效配置，`files` 是检查到的文件数，`ok` 是检查结果。配对失败时退出码为 1，按 `issues` 中的路径和消息修复后重试。配置无效时先修正配置。

- **全量检查**覆盖根 `README.md`、`docs/` 及 `.agents/notes/` 下 `proposed/`、`implemented/`、`rejected/` 中的 Markdown。跳过 `AGENTS.md`、归档和临时证据。启用新语言会显示已有主文缺少的译本。
- **文件名**使用大写 `README`、小写 `.md` 和小写语言后缀。检查器识别配置中的语言及 `en`、`zh`。全量检查忽略已有的主语言后缀文件或未启用的英中译本。工单新增或修改这些文件时会报错。
- **工单检查**在候选和集成阶段读取本次变更涉及的 Git 版本及配对文件。`--kind readme` 还检查本次改动的子目录 README。主文有实质改动时，需在同一工单同步所有启用的译本。比较改动时忽略空行和行尾空白，不能只在译文末尾加空格来通过检查。允许单独修正译文。检查失败时先处理阶段记录里的 `docs.issues`，本轮项目检查不会执行。
- **验证边界**包括主文与译本是否齐全、内容是否为空，以及常见 Markdown 标题层级、列表类型和数量、表格形状、代码和链接是否对应。检查器不判断实际写作语言。独立评审还要核实事实、术语、翻译语义、链接可达性和锚点。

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

Codex 和 DSH 对 `spec`、`review`、`approve` 使用只读权限，对 `build`、`repair` 使用工作区写权限。接入其他 agent 时可配置 `"runner": "command"` 和 `"command": ["my-agent", "--stdio"]`。程序从 stdin 读取提示词，在 stdout 返回最终结果，自行落实 `FACTORY_PERMISSION` 权限，按 `FACTORY_ROLE` 区分岗位。评审和审批需给出非空证据，末行分别为 `PASS` 或 `FAIL`、`MERGE` 或 `HOLD`。

## 产品与架构知识库示例

`factory context "查询词"` 只读取本机文件并打印有来源的摘要和缺口，不调用模型。`factory run` 会按工单标题与正文检索。每个 `root` 均可能扫描入口以外的相关 Markdown，请把根目录限制在获准使用的资料范围内。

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

一次性 `factory run` 处理当前可执行工单后退出。依赖未合入的任务保持 `queued`。`--after` 只能引用已入队的工单，多个 ID 用逗号分隔。存在 `held` 或 `failed` 时退出码为 1，收到 SIGINT 或 SIGTERM 时分别为 130 或 143。

| 状态 | 恢复方法 |
| --- | --- |
| `held` | 核查受保护路径、审批、修复预算、分支状态或集成冲突。解决原因后再重试 |
| `failed` | 检查运行器、超时、必需资料或无效裁定。先查看 `.factory/state/runs/<id>/<attempt>/` 的阶段证据 |
| 异常退出后遗留的 `running` | 重启协调器时核对已记录的集成提交。已合入则记为 `merged`，否则记为 `failed`，不会自动重放 |

`NO_CHANGES` 会让工单进入 `held`。若实现为空，检查获派目录、目标文件和忽略规则。若修复为空或撤销了全部交付，核对上一轮候选、检查和评审反馈。引擎保留现场与已有候选，不创建空提交。

队列位于 `.factory/state/queue/`。确认旧进程已退出后重新启动即可，不要手动删锁或改写状态。用 `git worktree list` 或 Orca 工作树列表查看保留的现场。确认需要重做时执行 `factory retry GW-1`，仅限 `held` 或 `failed`，随后由协调器在新的分支和工作树中处理。

## 自动化交付工单

`factory add <id> <标题> <正文> --kind skill|mcp|readme` 登记按工件验收的工单类型；省略 `--kind` 即 `software`。类型只影响交付要求和静态证据检查，阶段、权限、检查流程、评审与审批不变。可用示例、证据要求和复核要点见 [复盘与演进](evolution.md#生产力分支与文档交付)。

按需读取岗位手册。安装目录为 `.factory/tools/<平台>/skills/<名称>/SKILL.md`，缺失时回退到 CLI 随包的技能。完整清单见 [共享技能定义](../src/shared-skills.mjs)。

## 复盘与扩展

`factory retro` 输出报告，`factory retro --write` 生成 `.agents/notes/factory/` 下的复盘草稿。审核并提交新文件，避免下一批工单因工作树不干净而暂停。改进建议另开工单，独立复核后再将长期结论归入 `docs/`，详见[复盘与演进](evolution.md)。

新增团队可参照 `teams/standard.json` 编写团队定义，保留协调员和五个模型岗位。在工厂仓库执行 `factory build --team billing` 构建示例团队 billing，随后在目标仓库执行 `factory install codex --team billing` 和 `factory init --team billing --runner codex`。已有项目需显式修改配置中的 `team`。
