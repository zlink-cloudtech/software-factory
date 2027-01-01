# 单机运行手册

<a href="operations.md">简体中文</a> · <a href="operations.en.md">English</a>

[装配与卸载](#profile) · [运行条件](#limits) · [状态与指标](#observe) · [故障恢复](#recovery) · [备份](#backup) · [旧版迁移](#orca-run)

工厂按操作系统用户和 Git 工作树隔离记录。除装卸外，以下运维操作请在目标工作树的根目录、以运行 DSH 的同一用户执行。开发需求和恢复请求都在 **Factory** 会话中提出。

运行 `factory help` 查看命令总览，运行 `factory help install` 或 `factory install --help` 查看单条命令的用法和选项。也可以指定完整子命令，例如 `factory help docs check`。对支持 JSON 的命令，`factory --json status` 和 `factory status --json` 等效。

<a id="profile"></a>

## 确认装配和卸载范围

首次安装见[快速开始](../README.md#start)。使用官方 npm 版 DSH，保持终端与启动 Web 的环境使用相同的 `DSH_HOME`。默认位置为 `~/.dsh`。插件管理需要可以直接执行的 pnpm。装配前停止正在使用旧预设的会话，备份现有 Web 配置。

```sh
factory --version
dsh --version
factory install dsh --dry-run --json
factory doctor --json
```

预演在临时目录合成配置。`installed` 表示当前登记，`wouldChange` 表示实际执行是否需要修改。`doctor` 检查装配、开始新运行的项目条件和记录状态。未安装时它会返回非零退出码。静态检查通过后，仍应在重启的 Web 中确认只有一个 **Factory** 预设。

| 现象 | 处理 |
| --- | --- |
| `DSH_VERSION` 或 `PNPM_MISSING` | 核对版本及 `PATH`。DSH 需能解析随包的配置解析器。某些 pnpm 安装跳过了生成原生启动文件的步骤，终端能执行的包装脚本仍可能无法被宿主启动 |
| `PROFILE_CONFLICT` | 核对 `profiles/web/package.json` 中的基础层、Web 层和工厂登记。排查同名或旧岗位预设、改写预设的补丁、另一份包链接及宿主安装目录中优先解析到的同名包。保留其他插件，用原安装来源处理冲突 |
| `INSTALL_FAILED` | 检查 DSH 的插件管理诊断、磁盘空间和配置目录权限。先核对实际登记再决定下一步。不要反复强装或直接覆盖配置 |
| 能看到预设但无法推进 | 确认使用本机目录、工具调用模型及 `workspace-write`。核对实际启动的 DSH 版本和配置。沙箱或插件能力仍可在运行时拒绝执行 |

升级或移走安装目录前，先确认没有未完成运行。用原安装目录的命令卸载并重启 Web。

```sh
factory uninstall dsh --dry-run
factory uninstall dsh
```

卸载只请求 DSH 移除本包的 Web 登记，保留项目文件、运行记录和其他插件。安装或卸载重复执行时，目标状态已经满足就不会再次变更。新包需要重新装配。

<a id="limits"></a>

## 运行条件与上限

- 仅支持本机、可信、已有提交的 Git 工作树。准备好依赖并保持工作树和暂存区干净。不使用稀疏检出、忽略已跟踪改动的索引标记或依赖外部内容过滤器的项目。
- 基线必须提供[项目检查入口](architecture.md#interfaces)。检查在本地前台运行，不能交互。检查产生的文件应放在 Git 忽略的目录中。不要把凭证放进工作目录或请求正文。
- 一份候选最多 32 个 Git 可见的改动文件，每个文件最多 512 KiB，单文件差异最多 2 MiB。仅接受普通 UTF-8 文本文件的新增和修改，保留原执行位。链接、删除、重命名、二进制、隐藏路径和依赖目录不在支持范围。
- 工具按文件名或路径禁止写入，匹配时不区分大小写。以下文件名在任意目录都受保护。
  - 项目指令包括 `AGENTS.md`、`AGENTS.<tag>.md`、`CLAUDE.md` 和 `CLAUDE.local.md`。`<tag>` 为一段非空的 ASCII 字母、数字、下划线或连字符组合。
  - 包清单和锁文件包括 `package.json`、`package-lock.json`、`npm-shrinkwrap.json`、`pnpm-lock.yaml`、`yarn.lock`、`bun.lock` 和 `bun.lockb`。
- `scripts/check` 仅在工作树根目录下按此相对路径受保护。`Cargo.toml`、`pyproject.toml` 等其他清单不会自动受保护。检查脚本仍可能依赖可修改的源码和测试，维护者应检查测试有没有被削弱。
- 每个岗位阶段上限 10 分钟，同轮多个实现任务共享时限。项目检查、提问和单次授权各 2 分钟。清理可能需要额外时间。每个澄清周期最多回答三个问题，每版规格最多修订两次技术方案，每个实现轮次最多修复两次。

<a id="observe"></a>

## 看懂状态和指标

```sh
factory status --json
factory history --json
factory metrics --json
```

命令成功返回 `0`，参数无效、操作失败或诊断不通过返回 `1`。查询命令的 `ok` 表示查询是否成功。一个 `blocked` 运行也可以被成功查询。省略 `--json` 可看文本摘要。

| 输出 | 读法 |
| --- | --- |
| `status` | `run` 为空表示本工作树没有记录。核对 `id`、`revision`、`stage`、`rounds`、`reason`。`matches` 为假表示现场已变化或无法可靠读取。历史 `ready` 仍保留 |
| `history` | 可在命令后加运行 ID。按时间顺序返回最近 100 条事件。同一运行按版本定位。`stage` 是本次操作阶段，`nextStage` 是提交后的阶段，`round` 是已保存的候选数。`started` 后没有收尾事件时，先查进程 |
| `metrics` | `runs` 等于 `ready`、`closed`、`blocked`、`active` 之和。`pending` 是 `active` 中已有开始记录、待收尾的数量。`blocked` 仍占用工作树 |
| 尝试与耗时 | `repairs` 统计修复启动次数，`checkFailures` 只统计历史中已记录的检查非零退出码，`reviewChanges` 统计评审要求修改。`denied` 是岗位执行中观测到的工具权限或评审门禁拒绝次数。`stages` 中的 `attempts`、`meanMs`、`maxMs` 只统计有耗时的尝试。`reasons` 汇总事件原因码 |
| 编排 | `designReturns` 统计独立方案评审退回次数，`iterations` 统计通过的迭代。`buildRounds` 和 `tasks` 统计形成候选的实现轮次和任务数，`peakParallelism` 是已登记候选中的最大批次人数 |

例如，记录一次非零退出后修复成功，最终可以同时看到 `ready = 1` 和 `checkFailures = 1`。若检查改动了候选并以 `1` 退出，工厂会记录 `DRIFT`，没有有效检查回执，计数不会增加。因此，计数为零不能证明检查从未失败。

连续出现 `SANDBOX` 时先查宿主环境。修复次数增长时，按运行 ID 对照检查退出码和评审结论，区分测试失败与需求遗漏。没有固定告警阈值或后台采集进程。

<a id="recovery"></a>

## 故障恢复

1. **先查记录。** 记下运行 ID、版本、阶段、停止原因和 `pendingSince`。查看 DSH 中主会话、子会话及项目检查是否仍在运行。耗时长或命令暂时没有输出，不能证明进程已经退出。
2. **保留现场。** 停止其他写入，在原项目核对分支、提交、暂存区和工作树。单独检查未跟踪文件。怀疑有残留进程时先确认归属并等待或通过宿主停止，切勿删除锁文件或自动回滚。
3. **按原因决定。** `recoverable` 只表示记录的类型可能允许重试。仍需原会话、故障排除、无残留进程、现场与阶段开始时一致，以及本次操作的 DSH 授权。

实现或修复子会话提交的摘要最多为 2,000 个 UTF-16 代码单元。提交被拒后，该子会话只可修正并重交摘要，已写入的文件保留。若整个阶段最终阻塞，仍可能留下本地改动。当前阶段没有新候选时，先查看工作树，按实际回执判断检查和评审是否执行。`recoverable` 为假时，确认现场后可申请关闭。

```sh
git status --short --branch
git rev-parse HEAD
git diff --cached
git diff
```

| 现象或原因码 | 下一步 |
| --- | --- |
| `BUSY`、`ACTIVE`、`STALE`、`NOT_OWNER` | 已有执行、未完成运行、版本变化或会话归属不同。回到原会话查询最新状态，不重复发送旧请求 |
| `NOT_GIT_ROOT`、`DIRTY`、`CHECK_MISSING` | 回到正确根目录，处理已有改动，确认基线提交中已有可运行的检查入口 |
| `INTERRUPTED`、`CANCELLED`、`TIMEOUT`、`HOST_FAILURE` | 核对进程和文件。若仍有 `pendingSince` 却没有活动进程，视为未收尾。符合上述条件时才请求恢复 |
| `CAPABILITY_MISSING`、`SANDBOX` | 修复宿主配置或沙箱条件。保持受限权限，禁止切换到无约束执行。按中断流程核对后再决定是否恢复 |
| `DRIFT`、`WRITE_MISMATCH`、`NO_CHANGE`、`BAD_RESULT`、`REVIEW_INCOMPLETE`、`CLEANUP_FAILED`、`REPAIR_LIMIT`、`CLARIFY_LIMIT` | 保留文件，复核冲突、证据或清理状态。这些阻塞不能直接重试。确认现场后可请求关闭 |
| `AUTH_REQUIRED`、`NOT_RECOVERABLE` | 未获得单次授权或该状态不支持恢复。不要让模型推断同意。核对 DSH 的授权策略和实际运行状态 |
| `CLARIFY_UNANSWERED` | 问题和规格草稿保持待答。需要重新显示原问题时，在原会话明确要求继续 |
| `SPEC_REQUIRED` | 旧版未完成运行只支持查询与授权关闭。先核对现场，再申请关闭 |
| `DESIGN_LIMIT` | 方案修订额度已用尽。核对需求、影响面与评审问题，保留文件并申请关闭 |
| `CAPACITY` | 没有空闲子会话。等待释放并核对现场。若已部分写入，保留文件并申请关闭 |
| `TESTS_FIRST` | 当前实现没有保留计划中的回归测试改动。核对测试先行要求和工作树，保留文件后按阻塞流程处理 |
| `STORAGE` | 停止相关操作，核对磁盘、权限、数据库对和备份。不要新建空库替换原文件 |

**恢复**　在原会话说明“我已核对工作树和进程，请申请恢复这次中断”。核对弹窗中的操作、运行 ID 和版本，再决定是否单次授权。恢复只把阶段置回待执行，随后才能继续。

**关闭**　存在部分写入、无法恢复或原会话丢失时，可在同一工作树的 Factory 主会话要求“申请关闭未完成的运行，保留所有改动”。授权后进入 `closed`，释放名额，不能算作通过。先人工处理保留文件，再从干净基线开始。CLI 不提供强制解锁或代签命令。

<a id="backup"></a>

## 备份和恢复记录

`factory status --json` 或 `factory doctor --json` 的 `workspaceKey` 对应 `~/.software-factory/v1/<workspaceKey>/`。该键由工作树真实根路径计算。切换分支不换键，移动项目会换键。更换系统用户会换存储位置。

如果外部程序在工厂检查记录文件后、以可写方式打开前移走文件，SQLite 可能在原路径留下空文件。工厂复核文件身份时会报 `STORAGE`，在对该文件执行 SQL 前停止。恢复前保留整个故障现场，包括空文件和移走的原件。

递归复制有时不会保留目录权限。备份和恢复时，都要先以 `0700` 创建私有目标目录，再复制文件。每次复制完成后，用 `stat` 单独核对目标目录和所有文件的属主与权限，确认均归当前用户所有，目录为 `0700`，文件为 `0600`。

1. 停止相关 DSH 实例，确认没有活动的子会话、命令和数据库写入者。单独保存项目基线、本地改动和恢复所需的会话信息。
2. 将工作树记录目录中的全部文件复制到备份目录，包括 `runs.sqlite`、`lock.sqlite` 及存在的配套文件。不要把它们提交到 Git。
3. 恢复前先另存故障现场。仅在同一用户和相同项目路径下恢复匹配的整套备份。复查状态、历史和工作树，一旦版本或现场不一致，停止推进并人工核对。恢复工厂数据库不会恢复 DSH 会话。

常规查询只展示受限字段。数据库快照可能包含需求、文件名和评审证据，DSH 另有会话留存。首版没有自动历史清理，需监测本机空间并按项目数据策略保管备份。校验值用于发现记录损坏，不能证明同一账户下的数据未经人为改写。

<a id="orca-run"></a>

## 旧版迁移

旧版的 Orca 群、队列、分布式执行和审批后端已退出本版运行路径。先在原系统停止任务并备份资料，由原安装工具移除旧预设。不同版本的运行记录不自动转换。当前版本不会接管或清理旧安装。仓库自身的 GitHub PR 和发布流程仍由维护者管理。
