# 软件工厂架构

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[1 系统边界](#context) · [2 组件与隔离](#components) · [3 单队列](#queue) · [4 Issue 流水线](#pipelines) · [5 数据与恢复](#data) · [6 部署与治理](#operations)

本文面向维护者，沿用 [README](../README.md) 的订单筛选缺陷，追踪一项需求由谁接手、凭什么放行、在哪里确认交付。本文以 `main` 上的提交 `273ad02` 为基线，该提交的[包版本](../package.json)为 `0.9.0`。安装步骤见 README，尚未实现的设计不在本文范围内。

<a id="context"></a>

## 1 系统边界与两种交付路径

工单 `ORD-1` 报告订单列表漏掉了结束当天的订单。用户要求筛选单日时返回当天全部订单，排除次日订单，并为此补充回归测试。软件工厂以 Node.js 命令行程序在项目中运行，把这些条件写入规格，交给实现岗位。实现完成后，工厂对候选提交运行项目检查。检查通过后，独立的评审岗位才会评审这版改动。维护者可以从候选提交追到检查记录，判断哪一版改动经过了验证。

```mermaid
flowchart LR
    U["User"] -->|Request| F["Software Factory"]
    O["Operator"] -->|Decisions| F
    F -->|Role tasks| R["Codex / Orca / DSH"]
    R -->|Changes and reports| F
    F <-->|Worktrees and commits| G["Git"]
    F <-->|Issues and PRs or MRs| P["GitHub / GitLab"]
    O -->|Issue readiness| P
```

运行器执行岗位任务，工厂根据检查结果、项目策略和必要的人工决定控制流程。Git 保存代码版本和接收改动的基线分支。使用远端平台时，工厂还要核对平台上的 Issue 或合并记录。**判断走哪条路径，先看项目是否配置了 `pipelines`**。两条路径都可能创建 Issue。

| 选择条件 | 谁接手规格 | 如何确认交付 |
| --- | --- | --- |
| 由一个队列连续推进，省略 `pipelines` | [引擎](../src/engine.mjs)在同一张工单上继续开发 | 默认在集成复测通过后快进本地基线。若选择 GitHub 拉取请求（PR）交付，还要核验远端合并、受测内容和本地基线。成功后工单为 `merged` |
| 由授权人决定何时启动开发，配置 `pipelines` | 需求工单发布 Issue 后停在 `planned`。[调度器](../src/pipelines.mjs)从人工标记就绪的 Issue 中分配开发任务 | 调度器核验 GitHub PR 或 GitLab 合并请求（MR）的合并结果，确认本地基线已包含合并提交，检查适用的验收证据并同步 Issue。随后调度任务为 `done` |

README 示例使用新项目默认的单队列。[Issue 配置](../src/issues.mjs)中的 `issues.provider` 默认为 `gh`，只有单队列可以设为 `none` 来省略远端登记。Issue 流水线要求 `issues.provider` 与 `pipelines.provider` 一致，两者都用 `gh` 或都用 `glab`，并将 `delivery.mode` 设为 `pull-request`。

[本仓库](../.factory/config.json)使用 GitHub Issue 流水线，改动经独立分支的 PR 合入 `main`。因此，在这里看到 `ORD-1` 为 `planned` 时，应沿 Issue 查调度任务和 PR 才能判断修复是否交付。

<a id="components"></a>

## 2 组件职责与执行隔离

三个平台共用 [`factory` 命令入口](../bin/factory.mjs)。维护者可以从两个方向追踪一次派单。岗位收到什么指令取决于团队定义和当前阶段，岗位交回结果后能否继续则由引擎或调度器判断。

| 环节 | 源码职责 | 可核对的结果 |
| --- | --- | --- |
| 构建与安装 | [构建器](../src/build.mjs)按[团队定义](../teams/standard.json)和[流程契约](../src/contract.mjs)生成平台插件、技能和 `workflow.json`。CLI 安装命令在临时目录发起构建。[安装器](../src/install.mjs)负责预检，再按[平台适配器](../src/adapters/targets.mjs)的方案写入项目 | `.factory/tools/<platform>/` 保存安装包，可从中核对阶段和岗位映射。插件调用共享 CLI |
| 运行与调度 | CLI 读取项目配置。[引擎](../src/engine.mjs)分配工作树、生成候选提交并执行检查。[Issue 调度器](../src/pipelines.mjs)另管开发任务的分配与回收 | 工单记录执行阶段，调度任务记录当前分配 |
| 岗位执行 | [调用模块](../src/invoke.mjs)通常优先使用 `runners` 中的岗位设置，其次使用 `runner`，默认用 `codex`。Codex 和 DSH 每次启动新进程，从标准输入接收任务。Orca 复用固定群会话 | 引擎记录岗位回复作为证据，岗位无权改变工单状态或代替操作员审批 |

Issue 开发和协调端对远端候选的复验都使用获派团队的运行器。调度器将本次执行的 `runner` 设为该团队的 `agent`，同时清空 `runners`，使各岗位使用同一运行器。

### 隔离与工作树

`ORD-1` 的规格修订和代码修复都可以交给 `repair`。规格阶段一律为 `read-only`，修订结果通过 JSON 返回。进入代码阶段，只有 `build` 和 `repair` 获得 `workspace-write`，限在指定工作树改动所需文件。引擎核对受保护路径并提交，每轮从候选提交另建检查工作树，检查通过后在其中进行只读评审。单队列集成时再建工作树，验证候选与最新基线合在一起的结果。

[工作树适配器](../src/adapters/workspace.mjs)默认在本次执行的 `runner` 为 `orca` 时调用 Orca，其余情况调用 Git，可用 `workspaceProvider` 单独指定。工厂核对仓库、分支和提交，拒绝[复用实现工作树做检查](../test/workspace-engine.test.mjs)。释放时若身份改变或存在未提交改动，就保留现场。

工作树隔离工作文件，同一系统账户的进程仍共享主机权限。项目检查可能在人工确认前执行候选代码，因此本机和远端执行端都需要可信的运行环境与代码。自定义 `command` 运行器须自行落实沙箱权限。

<a id="orca-run"></a>

### Orca 原生群与自动化记录

[Orca 派单模块](../src/orca.mjs)为各岗位核对独立机器人和固定群席位，通过原生自动化发送任务摘要、临时任务文件引用和唯一标记。工厂只接收本次派单对应成员会话的最终回复。若回执标识冲突或席位改变，工厂停止等待。

排程异常时，先查原生自动化记录和群消息，再按派单标记核对工厂回执。一般工单的 `room.jsonl` 位于本次尝试目录，协调端复验远端候选时则写入状态目录下的 `remote-checks/<id>/<UUID>/`。[PR 返修](../src/repair.mjs)未传入 `recordDispatch`，不会生成这份回执文件。再次派单前需确认旧排程已停止。

<a id="queue"></a>

## 3 一张工单如何通过单队列

单队列用 `state` 表示工单所处的状态，用 `stage` 记录最近一次阶段事件。例如 `ORD-1` 的状态为 `running` 时，阶段可能是实现 `build`、候选检查 `check` 或集成复测 `integration-check`。要判断还有谁在等待它，需看其他工单的 `dependsOn`。只有列出的前置工单全部达到 `merged`，[引擎](../src/engine.mjs)才会调度后续工单。

下图只画出通往交付的部分状态转换。工单在开发和集成时都会进入 `running`。

```mermaid
flowchart TD
    Q["queued"] --> D["running"]
    D -->|Approval required| H["needs-human"]
    H -->|Approved| M["merge-queued"]
    D -->|No approval required| M
    M -->|Integration| I["running"]
    I -->|Local| F["merged"]
    I -->|GitHub PR| P["pr-ready"]
    P --> O["pr-open"]
    O -->|Verified sync| F
```

### 从规格到合并队列

| 处理环节 | 继续条件 | 条件未满足时 |
| --- | --- | --- |
| 规格与澄清 | [规划模块](../src/planning.mjs)保存初稿，澄清后追加技术任务。引擎验证规格结构和独立审查证据，再按配置登记 Issue | 若需确认订单按哪个时区划分日期，工单停在 `needs-clarification`。本轮问题答完后回到 `queued`，下次沿用初稿与答案重新扫描。规格结构有误时，`spec-fix` 最多修订 `maxSpecRepairs` 次（默认 2 次）。用尽次数仍未通过，或独立审查证据无效，工单转为 `held` |
| 候选与返修 | 候选通过项目检查和适用的逐项验收命令后，交独立评审。单队列保存评审意见作为证据，评审者的结论不决定放行 | 检查未通过时，修复岗位根据失败记录改动代码，引擎对新提交重新检查。用尽修复次数仍未通过则为 `held` |
| 合并策略 | 无须人工确认或已获批准的候选进入 `merge-queued` | 需要确认时停在 `needs-human`，等待期间不占执行名额。授权操作员拒绝后为 `rejected` |

[合并策略](../src/merge-policy.mjs)默认按风险判断，命中人工复核路径或超过变更行数上限时需要确认。手动模式要求逐单确认。即使在自动模式下，行数未知或显式指定 `--require-human` 也要人工确认。示例中的 `ORD-1` 指定了后者。批准只适用于本次尝试的完整候选提交。引擎在批准和集成时核对规格、候选、策略配置和检查及评审记录的摘要，防止分支移动后沿用旧证据。

### 为什么还要复测

无依赖冲突的工单可在 `concurrency` 限额内并行开发。假设另一张工单先合入了日期转换函数，原先通过的订单筛选测试就没有覆盖这次组合。引擎按进入合并队列的时间串行集成，把候选合到最新基线的独立工作树里，重新评估风险并运行检查。发生合并冲突、出现新的人工复核理由或复测不通过时，工单转为 `held`，基线保持不变。

本地交付将基线快进到受测的集成提交。选择 [GitHub PR](../src/pull-request.mjs) 时，引擎分别固定候选和集成提交，工单进入 `pr-ready`。打开 PR 时若本地基线已向前推进，工单重新排队集成。成功建单或复用 PR 后进入 `pr-open`。

`ORD-1` 指定了 `--require-human`，人工批准允许工厂在集成通过后创建 PR。即使开启 `delivery.autoMerge`，工厂也不会自动合并该 PR。其他符合自动合并条件的 PR 即使已在 GitHub 上合并，工单仍为 `pr-open`。同步时须确认远端合并提交已包含在本地基线内，且文件树与受测集成树一致，才记为 `merged`。[关闭但未合并的 PR](../test/merge-engine.test.mjs) 在同步后使工单转为 `rejected`，依赖它的工单继续等待。

<a id="pipelines"></a>

## 4 Issue 流水线与远端交付

<a id="setup"></a>

### 三条线如何交接

在[本仓库的配置](../.factory/config.json)下，假设需求线把 `ORD-1` 发布为 GitHub Issue。原需求工单停在 `planned`。开发线以 Issue 为依据分配任务，另建开发工单。交付线追踪 PR，合并后更新调度任务。**查需求看 Issue，查谁在做看调度任务，查哪版代码已合入看 PR 和基线。**

```mermaid
sequenceDiagram
    participant P as Planning
    participant H as Operator
    participant R as GitHub / GitLab
    participant S as Scheduler
    participant W as Worker
    participant D as Delivery
    P->>R: Publish Issue
    H->>R: Mark Issue ready
    S->>R: Verify Issue and grant
    S->>W: Lease Issue at base
    W-->>S: Candidate and evidence
    S->>R: Publish PR or MR and label
    D->>D: Verify each criterion on the integration tree
    D->>R: Check remaining gates and request merge
    R-->>D: Confirm merge commit
    D->>D: Verify local base and evidence for the merged tree
    D->>R: Sync Issue
    D-->>S: Mark job done
```

图中是本仓库启用逐项验收后，工厂发起合并的成功路径。顶层 `delivery.autoMerge` 控制交付扫描，本仓库设为 `true`。关闭时，开发线仍可推送分支、创建 PR 并写标签。开启后扫描可以实际提交合并请求，也会核对已关联 PR 的人工合并结果。

<a id="ready"></a>

### 从人工就绪到开发租约

[需求池](../src/backlog.mjs)也接受手工创建的 Issue，须有明确的标题、目标、范围和验收标准。无论来源，列入 `pipelines.operators` 的操作员都要在定稿后添加 `factory:ready`。工厂核对标签事件和内容编辑时间。标题、正文和分派标签决定修订 `revision`，本次加标签的事件编号决定授权代次 `generation`。更改需求或分派条件后须重新标记就绪，旧授权不能覆盖新范围。

开发工单的 `kind` 固定为 `software`，不会通过 Issue 继承原工单的交付类型、`--require-human` 或 `dependsOn`。开发授权来自 Issue 的就绪标记，合并另受交付策略约束。[调度器](../src/scheduler.mjs)从 Issue 正文或分派标签读取依赖，按同仓库 Issue 编号匹配前置任务。前置任务全为 `done` 后，调度器再按优先级、排队顺序和团队能力、容量匹配执行端。每次领取产生分配序号 `fence` 和租约令牌。执行端凭令牌续约和回传结果，租约过期的任务进入 `quarantined`。后续关联 PR、更新候选和结单还要核对分配序号，避免旧结果覆盖新分配。

### 从候选到发布

执行端沿用 Issue 范围，拆分技术任务，再实现、检查和评审。开发工单到达 `candidate` 后，由执行端回传单提交补丁和证据摘要。[调度端](../src/pipelines.mjs)核对授权、分配和基线，按[补丁重建候选](../src/candidate.mjs)，核对提交、文件树和受保护路径。远端执行端提交的候选还要在调度端重新检查和独立评审。

调度端创建或复用 PR 并登记回执。[平台适配器](../src/adapters/backlog.mjs)确认当前账号是获授权的 PR 作者，核对仓库、源分支、目标分支、候选提交及非草稿状态。若从未标过 `factory:merge`，工厂可自动添加。已有有效授权可以复用，已撤销或来源不明时停止。随后工厂将 Issue 标为 `factory:in-review`。

<a id="deliver"></a>

### 交付门禁与返修

[交付扫描](../src/delivery.mjs)也处理带有效合并授权的人工 PR。[平台检查](../src/adapters/delivery.mjs)涵盖 PR 声明的远端合并依赖、分支保护、持续集成（CI）和原生审批。工厂另查受保护路径和变更风险。本仓库对常规低风险改动还调用决策服务，达到阈值或服务不可用时要求人工复核。建议不能解除已有门禁。

本仓库启用 `ownerSelfReview`。要在 GitHub 上使用这项自审规则，PR 作者须为获授权的操作员，且是个人仓库所有者或所属组织的在任管理员。只有该作者最近一次评审针对当前 PR 提交，状态为 `COMMENTED`，正文恰为 `factory:owner-approve <head>`（其中 `<head>` 为完整提交哈希），工厂才将这次自审计为风险复核确认。它不计入 GitHub 要求的原生审批数。

CI 失败时的[自动返修](../src/repair.mjs)和操作员根据 GitHub 评审反馈发起的返修，都要求 PR 已由工厂发布并登记，且 `factory:merge` 和 `factory:repair` 授权均有效。评审反馈返修还须启用 `reviewEvidence`。合并冲突不会触发自动改码。返修后重新检查、独立评审并核对授权和远端版本，再推送新提交。

<a id="acceptance"></a>

### 逐项验收与依赖解除

本仓库启用 `pipelines.delivery.reviewEvidence`。[结构化评审](../src/review-gate.mjs)缺项、格式不符、报告未实现或发现中高严重度问题时，引擎要求修复。工厂提交合并请求前，还需对已登记的工厂 PR [逐项验证集成树](../src/pr-acceptance.mjs)。例如，工程检查通过后，仍要验证结束当天的订单是否齐全。项目可按 Issue 和修订在 `acceptanceChecks` 中指定逐项命令。本仓库共享配置未指定，须由授权操作员实测并在本机交互终端确认。若平台要求合并队列或列车，固定基线的验收无法覆盖未来组合，须人工处理队列并核验实际合并树。

远端合并后，工厂还要核对本地基线和实际合并树。调度端本地基线尚未包含合并提交时，交付扫描结果的 `sync` 字段为 `awaiting-base`。基线已包含合并提交，但验收证据无法覆盖实际合并树时，该字段为 `awaiting-acceptance`。两种情况下调度任务都仍为 `candidate`。两项通过并同步 Issue 后，[调度任务才进入 `done`](../test/pipelines.test.mjs)，依赖它的任务才可领取。

<a id="data"></a>

## 5 数据、证据与故障恢复

### 先定位项目，再关联记录

同一仓库的两个独立克隆可以各有一张 `ORD-1`。[存储模块](../src/storage.mjs)为新登记的 Git 项目分配 UUID，在 Git 公共目录的 `factory-storage.json` 保存项目标识和存储根目录。同一克隆的关联工作树共享此指针，独立克隆各自登记。默认项目目录为 `~/.factory/projects/<UUID>/`。

运行 `factory storage status` 查看存储位置。已登记项目的 `dir` 是实际目录，尚未登记且没有旧队列时为 `null`。旧文件后端在 `.factory/state/` 保存队列。若返回关联工作树的旧队列清单，各目录见 `sources[].dir`。只有使用旧文件后端的项目才需要在启用 Issue 调度前[核验并迁移](../src/storage-admin.mjs)到 SQLite。

| 要追踪的对象 | 记录位置与关联方式 |
| --- | --- |
| 工单与尝试 | [`state.db`](../src/adapters/sqlite.mjs) 按项目内的工单 ID 保存当前记录，按顺序追加阶段事件。`attempt` 区分执行尝试，`round` 区分同次尝试内的检查轮次 |
| 调度任务与 PR | [`control.db`](../src/scheduler.mjs) 以平台、仓库和 Issue 编号组成的 `issue.key` 保存当前任务。候选回执关联开发工单 ID 和提交。调度端另记 PR 编号和当前提交，重新授权替换任务后仍保留 PR 关联历史 |
| 单队列逐项验收 | 候选检查 `*-check.json` 和集成复测 `*-integration-check.json` 的 `criteria` 字段分别保存本轮实际执行的逐项命令结果 |
| Issue 流水线中已登记工厂 PR 的独立验收 | [`acceptance/`](../src/acceptance.mjs) 下的记录绑定 Issue 内容、修订、授权代次、分配序号、PR、来源分支、候选提交、集成基线和检查策略。记录中的文件树用于比对实际合并结果 |

沿用第 3 章的单队列示例。假设 `ORD-1` 首次执行时检查失败，修复一次后通过检查并完成独立评审。在项目目录的 `runs/ORD-1/1/` 下，对比 `0-check.json` 和 `1-check.json` 的提交与进程结果。`policy.json` 关联候选检查与评审摘要，人工决定另存 `human.json`。只有操作员批准、工单进入集成并完成复测后，才会生成本例的 `1-integration-check.json`。

走 Issue 流水线时，沿需求工单查 Issue，再从调度任务查开发工单和 PR。开发尝试的文件在执行端，远端候选的复验记录在调度端。若 PR 已返修，最初回传的提交可能早于当前 PR 提交，应按后者核对验收记录中每项命令的结果或人工确认。

<a id="recovery"></a>

### 事务边界与故障恢复

工厂用进程锁防止多个协调进程同时推进同一队列。SQLite 在同一事务中保存工单及随附的数据库事件，调度器用独立事务处理领取、续约和回传。两库、证据文件、Git 和远端平台之间没有共同事务。中断后，单条日志只能说明执行到了某一步。

- **本地快进后中断。** 单队列[引擎](../src/engine.mjs)重启时只核对没有 `external` 标记且状态仍为 `running` 的工单，检查准入证据、集成复测、父提交和基线历史。能证明快进已完成才补记 `merged`，否则记为 `failed`。普通工单在 `failed` 或 `held` 时可重试，下次执行另计一次尝试。
- **远端合并回执不明。** [交付模块](../src/delivery.mjs)在提交请求前记录意图。超时可能发生在平台已经受理之后，后续扫描先核对远端合并结果或队列条目。结果不明时保留记录，避免重复提交。
- **开发租约失效。** 人工恢复前先停调度器，核对执行端工作树和远端 PR。只有 `quarantined` 或 `candidate` 任务可按当前 `fence` 重试或取消。重试还要求记录中的授权有效且未关联 PR。取消调度任务不会撤销已发生的远端写入。

<a id="operations"></a>

## 6 部署、观测与治理边界

<a id="workers"></a>

### 单机和多机如何共用一个调度端

Issue 流水线把任务分配、候选发布和交付核验集中在调度端。下图中的本机和远端执行端可以分别启用，也可以并存。需求线独立运行，通过远端 Issue 交接。

```mermaid
flowchart LR
    subgraph Host["Scheduler host"]
        S["Scheduler"] <--> C[("control.db")]
        S <-->|Lease and candidate| L["Local worker"]
        S --> V["Verification and delivery"]
    end
    W["Remote workers"] -->|Poll, renew, return| S
    S -->|Lease| W
    S <-->|Issues and publication| P["GitHub / GitLab"]
    V <-->|Checks and merge| P
```

[`factory start`](../src/pipeline-cli.mjs) 默认由本机领取任务。提供 `--roster` 后，调度端开放执行端接口，同时指定 `--scheduler` 可关闭本机领取。调度端仍要能运行项目检查和评审。各端启动前核对当前基线分支、已提交的项目配置与 `origin` 的拉取和推送地址。执行端的本地基线提交必须与分配一致。

[远端执行端](../src/worker.mjs)主动长轮询，回环地址以外必须使用 HTTPS。调度端按名册核对每次请求的执行端身份和专属身份令牌，并限定可用团队。续约和回传结果还须提供本次分配的租约令牌。

执行端先核对获派团队的名称和 `agent` 是否与本机配置匹配，再用该团队的 `agent` 作为本次运行器，清空本次执行的岗位覆盖设置。心跳失败时，执行端请求中止正在执行的工作。网络恢复后仍须以调度端的租约和候选记录判断结果。

**同一需求池只运行一个调度端。** 各独立克隆的进程锁和调度数据库相互独立，无法阻止另一台机器重复分配。增加执行端能扩大开发并发，调度端停机仍会中断派单和续约。切换主机前需停旧实例，保留调度记录并核对[未完成的操作](#recovery)。

<a id="monitoring"></a>

### 看板、工单记录与遥测

[`factory web`](../src/web.mjs) 默认汇总本机存储根目录下的已登记项目，`--current` 限定当前项目。服务只监听 `127.0.0.1`，仅接受 GET 请求。Web 和 CLI 共用[进程内查询服务](../src/factory-service.mjs)。控制台读取工单摘要，详情页按需查询执行记录，监控页汇总阶段和群派单数据。CLI 的 `factory status` 提供更完整的本地工单字段，Web 不提供审批或重试入口。

[工单视图](../src/ticket-view.mjs)可按同一项目内的 Issue 关联多张工单，把被接替的记录归入历史。匹配当前开发工单的调度任务已有 PR 且为 `done` 时，视图可标注已交付。SQLite 项目还可从 `board-history.json` 读取与状态、尝试和更新时间相符的本地标注。**历史分类不改写工单状态。** 当前实现没有统一的工单终态归档机制，历史中也可能有待补验收的记录。

[`factory metrics`](../src/metrics.mjs) 比较相邻时间窗口的耗时、失败和已知用量。可选的 [OTLP 导出](../src/telemetry.mjs)按白名单发送阶段指标、追踪和日志，默认关闭。[Prometheus 查询](../src/prometheus.mjs)汇总同一后端最近 48 小时的阶段执行量，无法按项目拆分。遥测只能辅助排障，不能作为交付凭证。

### 上游资料如何进入岗位任务

`factory context` 展示项目配置的[产品和技术资料](../src/knowledge.mjs)及缺口。单队列按工单内容检索相关片段。Issue 流水线只载入入口索引，岗位可用 `factory knowledge read <index> <path>` 按需读取指定库中的资料。资料只供核对需求和事实，不能改变任务或授予权限。

本仓库配置为 `"knowledge": []`，未配置知识库会显示为资料缺口。若项目声明了必需入口但无法读取，`factory context` 会报告缺口，`factory run` 则在领取工单前停止。流水线开发岗位在构造任务时遇到同一问题，该次调用也会失败。

### 哪些改动能进入检查

[引擎](../src/engine.mjs)只允许普通候选新增或修改常规文件，拒绝删除、类型变化、符号链接和子模块。内置的 `.factory`、`.gitmodules` 及项目的 `protectedPaths` 都禁止普通候选改动。`merge.humanPaths` 用于风险判断，命中时按风险策略要求人工确认。人工确认不能解除路径保护。

单队列先按交付类型做[静态检查](../src/productivity.mjs)。`skill` 检查技能文件，`mcp` 检查服务实现和测试，`readme` 检查说明文件。默认的 `software` 跳过这一步。随后引擎执行适用的文档配对和治理检查。任一检查失败，本轮即记为失败并跳过项目检查命令。

GitHub 上的[维护者提案](../src/adapters/maintenance.mjs)是受保护文件的有限例外。`maintenanceProposal` 绑定指定工厂 PR、Issue、原始提交和逐一列出的授权文件。返修须从已核验的检查点恢复。交付时，工厂要从[返修记录](../src/repair.mjs)核实新提交和授权，并按[自审规则](#deliver)核对指定所有者对当前提交的确认。GitHub 要求的原生审批仍须满足。

### 变更范围与验证依据

调整运行器时，[调用参数](../src/adapters/runners.mjs)和[平台安装文件](../src/adapters/targets.mjs)分别影响实际进程和安装产物，可对照[岗位执行测试](../test/invoke.test.mjs)与[安装测试](../test/install.test.mjs)核查。改动看板分类需核对[视图测试](../test/web.test.mjs)。若要改变依赖何时解除，还需分别核对[单队列](../test/engine.test.mjs)和[调度器](../test/scheduler.test.mjs)的条件。

回到 `ORD-1`。在看板的当前和历史列表中按项目查到工单后，单队列看工单是否为 `merged`。Issue 流水线沿 Issue 编号用 `factory pipeline status` 核对调度任务。即使 PR 已合并，任务仍为 `candidate` 时也要查基线、验收和 Issue 同步进度。任务达到 `done` 才说明这次交付已完成。
