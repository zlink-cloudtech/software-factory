# 软件工厂架构

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[概述](#概述) · [总体架构](#总体架构) · [关键流程](#关键流程) · [数据模型](#数据模型) · [扩展与平台适配](#扩展与平台适配)

## 概述

软件工厂通过共享的 `factory` CLI 编排规格、开发、独立检查和交付。项目可以运行单队列，也可以通过 Issue 把需求、开发和交付分成三条生产线。两种方式共用规格检查和开发能力，交接点和完成凭证各有定义。

本文面向维护者和扩展者，说明组件职责、工单流转、持久化边界和平台适配。日常操作见[运行手册](operations.md)，生产线接入与恢复见[流水线手册](pipelines.md)。

本文的工单终态归档为目标设计。目标是让历史记录、工单状态和交付结果使用一致的口径。标为「目标设计」的章节描述预期行为，现行实现仍以对应的源码和运行手册为准。

## 总体架构

命令入口加载项目配置并启动对应的控制流程。单队列由引擎维护工单和合并队列。Issue 流水线由需求端登记 Issue，调度端向本机或远端执行端发放租约，候选和交付结果由调度端核验。Git 和 Issue 平台提供基线、授权与交付凭证，工厂在本地保存相应的判断和证据。

| 想追踪的行为 | 从哪个模块开始 |
|---|---|
| 工单如何进入流程 | [命令入口](../bin/factory.mjs)加载配置，[引擎](../src/engine.mjs)管理依赖、尝试与状态 |
| 如何从需求得到 Issue | [规划](../src/planning.mjs)保存草案，[澄清](../src/clarification.mjs)记录答复，[校验](../src/spec-schema.mjs)检查结构与证据，[发布](../src/issues.mjs)核对回执 |
| 单队列如何决定合并 | [策略](../src/merge-policy.mjs)计算风险。引擎负责串行集成，[PR 模块](../src/pull-request.mjs)和[自动合并模块](../src/auto-merge.mjs)核对远端 |
| 已授权的 Issue 由谁执行 | [生产线](../src/pipelines.mjs)连接[需求检查](../src/backlog.mjs)、[调度](../src/scheduler.mjs)和[执行端](../src/worker.mjs)。领取任务后，旧分配的结果不能代替当前结果 |
| 谁核对远端交付 | [候选复验](../src/candidate.mjs)、[交付](../src/delivery.mjs)和[修复](../src/repair.mjs)分别检查候选、合并条件和修复授权 |
| 工单和调度记录存在哪里 | [工单存储](../src/storage.mjs)的文件后端保存工单 JSON，SQLite 后端还随工单写入事件。[调度器](../src/scheduler.mjs)为 Issue 流水线另存授权、租约和候选回执 |
| 如何查询工厂运行情况 | [工厂查询服务](../src/factory-service.mjs)确定项目范围、读取工单并汇总阶段和派单指标。[Web 服务](../src/web.mjs)将只读查询提供给控制台和监控看板 |

### 工厂查询服务

`factory status` 和 `factory metrics` 直接在进程内调用查询服务，无需启动 Web 服务。引擎和查询服务通过[工单读取模块](../src/ticket-records.mjs)统一处理旧工单的类型和入口默认值。CLI 的工单状态含本机执行信息，仅供本机命令使用。Web 端通过[工单视图](../src/ticket-view.mjs)选取可展示的字段，按项目关联调度进度和历史标注。跨项目查询使用登记表中的项目标识，同名工单按项目区分。

控制台刷新时只读取工单摘要，打开详情时再查询单张工单。独立监控看板按时段读取汇总指标，按页获取派单明细。两端共用本机只读接口，保留 `/api/board` 供旧客户端读取完整快照。可单独将监控入口指向外部看板，接口和配置见[运行手册](operations.md#web)。

### 本机进程锁

单队列、流水线调度和存储维护共用[进程锁](../src/process-lock.mjs)。获取锁时用符号链接一次写入 PID 和随机标识。回收前核验持有者和同一把锁的回收者均已退出，存活或无法确认退出的进程仍受保护。短 SQLite 写事务串行化回收，事务随进程退出释放。回收时以原子重命名替换持有者并消耗回收标记，所以回收中断后下一次调用可以重试。Git 关联工作树共用 Git 公共目录中的回收互斥文件。

### 阶段与权限

[团队模板](../teams/standard.json)定义岗位职责。[流程契约](../src/contract.mjs)用 `WORKFLOW` 说明阶段顺序，`permissionFor` 给出岗位权限，`botMap` 提供默认名称。使用 `factory workflow` 可以查看当前模板的映射。

- **规格阶段只读。** 即使调用修复岗处理 `spec-fix`，它也只能返回修订后的规格。能否进入开发取决于[规格检查](specification.md)和项目的交付方式。
- **引擎负责提交。** 只有代码阶段的 `build` 和 `repair` 能写获派工作树。岗位不得提交或切换分支。引擎检查分支、HEAD 和只读工作树是否干净。
- **评审和审批分开。** `review` 记录疑点。名称为 `approve` 的岗位没有审批权，能按需整理证据。生产线启用建议时也只能[提高复核要求](pipelines.md#deliver)。

### 终态归档的组件职责（目标设计）

引擎和流水线调度端分别核验自己负责的流转，并经工单存储提交状态与事件。工单记录是看板生命周期的权威来源。调度任务、Git 和 Issue 平台为状态转换提供证据，看板从已持久化的工单状态判断归档资格。执行端与评审岗位只提交执行结果或证据。需要人工决定时，由授权操作员作出决定，再由引擎或流水线调度端核验并持久化对应的状态转换。

## 关键流程

### 流程核心

![规格通过后，单队列检查集成结果，完成时为 merged。三条生产线等待 Issue 授权，交付核实后为 done。](images/workflow.png)

<details>
<summary>查看英文流程图</summary>

![English workflow diagram for the single queue and three pipelines](images/workflow.en.png)

</details>

图中只画成功路径。以日期筛选为例，产品岗确认“结束日也计入”，技术岗把它关联到实现和测试任务。独立评审者提供原文证据，引擎检查每个验收条件是否都有对应任务和证据。缺少时，流程会在写代码之前停下。

### 隔离与工作树

两个工单可能从同一基线出发，单独测试都通过，合在一起却失败。单队列允许并行开发，但按入队时间逐个集成，时间相同时按工单号排序。轮到第二个候选时，基线可能已经包含第一个候选。这就是集成时再次执行检查的原因。

| 工作树用途 | 检出的内容 | 引擎要确认什么 |
|---|---|---|
| `work` | 开发分支 | 改动确实存在，范围符合规则，没有删除、类型变化或受保护文件变更 |
| `inspection` | 候选提交 | 从干净的检出验证交付文件、文档配对和项目测试 |
| `integration` | 最新基线和候选的临时合并结果 | 重新检查风险、改动范围、测试结果和入队依据，确认基线没有移动 |

隔离由工具完成，工厂不复制项目文件，也不维护自己的工作树。`src/adapters/workspace.mjs` 导出 `workspaceProvider(root, config)`，提供 `acquire({purpose, ref, id, attempt, out})` 取得工作树句柄，提供 `release(handle)` 按原句柄释放。`purpose` 区分 `work`、`inspection` 和 `integration`，`ref` 是要检出的提交或基线。

- 默认 `runner` 为 `orca` 时，提供方默认走 `orca worktree create` 与 `orca worktree rm` 的原生工作树，`workspaceProvider=orca`。
- 其余 headless runner 使用 `git worktree add` 与 `git worktree remove`，`workspaceProvider=git`，检查与集成工作树针对已存在的提交加 `--detach`。
- 配置项 `workspaceProvider` 可选 `git` 或 `orca`，用来覆盖默认选择。
- `codex exec --ephemeral` 与 `--worktree` 互斥，`dsh headless` 没有独立工作树参数。工厂已通过提供方建好工作树，调用这些 runner 时不得再让它们创建。
- 重启后可恢复持久化合并队列，旧进程保留的工作树需按[运行手册](operations.md#持续运行与恢复)核查。工作树不隔离系统权限，人工审批前就可能执行候选代码，详见[检查环境](operations.md#配置与权限)。

### 独立修复

候选 `check` 的失败证据交给 `repair`。启用结构化评审时，引擎核验评审岗位提供的证据，并将门禁确认的问题纳入同一返修预算。评审岗位提供观察和证据，返修由引擎门禁触发。修复后，引擎提交改动并在新工作树重新验证。达到 `maxRepairs` 后仍未通过则进入 `held`。修复由独立岗位复审。

Codex 和 DSH 每次调用启动独立进程。Orca 通过不同机器人隔离岗位，同一岗位跨工单和轮次复用固定群成员会话。每次派单都要重新核对工单与工作树，不能假设会话上下文已清空。

**失败发生的位置决定了恢复办法。** 空实现、空修复或全部还原会触发 `NO_CHANGES`。候选检查可以触发修复，集成冲突或集成检查失败则进入 `held`。运行器异常通常进入 `failed`。重启前先看[运行手册](operations.md#持续运行与恢复)。生产线的远端 CI 修复另需[修复授权](pipelines.md#deliver)。

### 工单状态图（目标设计）

这张图描述单队列与 Issue 流水线共用的工单生命周期。需求与开发共用一张工单时，授权后由 `planned` 进入 `queued`。分别存储时，图中虚线表示开发端以独立工单接手并从 `queued` 开始。控制端确认交接后，将原需求工单置为 `superseded`，记录对应的接手工单 ID。各执行步骤及其证据由阶段事件记录。

```mermaid
flowchart TD
    Q["queued"] --> R["running"]
    R --> C["needs-clarification"]
    C -->|answers complete| Q
    R -->|Issue published| P["planned"]
    P -->|ready, same ticket| Q
    P -. separate successor .-> Q
    P -->|handoff verified| S["superseded"]

    R -->|Issue candidate| B["candidate"]
    B -->|verified, PR linked| O["pr-open"]
    R -->|human gate| H["needs-human"]
    R -->|policy allows| M["merge-queued"]
    H -->|approved| M
    H -->|rejected| J["rejected"]
    M -->|checks pass| T["pr-ready"]
    T -->|PR created| O
    T -->|base advanced| M
    M -->|acceptance and baseline| D["merged"]
    O -->|merge, acceptance, sync| D
    O -->|unmerged and rejected| J

    R -->|execution fails| F["failed"]
    R -->|gate blocks| L["held"]
    M -->|integration blocked| L
    Q -->|authorization absent| L
    F -->|retry authorized| Q
    L -->|block resolved| Q
    R -->|execution uncertain| U["quarantined"]
    B -->|verification uncertain| U
    U -->|retry after review| Q

    N["Eligible non-terminal ticket"] -->|authorized cancellation| A["cancelled"]
    N -->|verified handoff| S

    D --> Z["History"]
    J --> Z
    A --> Z
    S --> Z
```

- **单队列交付。** 引擎按项目策略进入 `needs-human` 或 `merge-queued`。进入集成时，引擎执行合并和复测。本地交付须核验验收证据，并确认快进结果已进入目标基线，才能写入 `merged`。配置 PR 交付时，工单先进入 `pr-ready`。
- **Issue 流水线交付。** 需求发布后进入 `planned`。当前授权、依赖和执行资格核验通过后才能领取开发任务。调度端复验候选并关联 PR 后，工单进入 `pr-open`。CI 返修可以更新同一 PR 的候选提交。
- **PR 合并后的待办。** 工单保留 `pr-open` 直到合并、验收和适用的同步都已核验。远端已合并时，缺少必要验收证据显示「待补验收」，本地基线或适用的 Issue 尚未同步显示「待同步」。两项待办独立判断，可以同时显示。工单保留 PR 和合并提交，供核验和补验收。
- **排障与恢复。** 单队列的 `failed` 和 `held` 可按现有条件重试。Issue 流水线的 `held` 等待授权或其他阻断解除，`quarantined` 表示租约、运行或候选结果需核查。恢复前核查是否仍有执行或尚未确认的远端写入，并核对当前授权与分配。已有 PR 时在交付路径核查其结果。
- **关闭与替代。** 图中的「Eligible non-terminal ticket」表示满足关闭前提的工单。取消或替代前须确认原执行已停止、旧分配无法再发布、在途 PR 已有明确处置。控制端须先核实不确定的远端结果。PR 关闭且未合并仅作为处置证据，最终态取决于授权处置原因。取消或替代时关闭 PR，对应 `cancelled` 或 `superseded`。依据未合并结果确认拒绝交付时，才进入 `rejected`。已经核实合并的工单留在交付路径处理待补验收或待同步。

#### 最终态与归档

| 状态 | 进入条件 | 解除依赖 |
|---|---|---|
| `merged` 已合入 | 工单的验收证据已核验，目标基线已包含对应交付结果。走 PR 交付时还须核验远端合并并完成本地基线同步，Issue 流水线还须完成 Issue 同步 | 是 |
| `rejected` 已拒绝 | 授权处置结论为拒绝交付。依据为当前候选的操作员拒绝决定，或所属 PR 已核验关闭且未合并并据此确认拒绝 | 否 |
| `cancelled` 已取消 | 授权操作员决定终止该工单，控制端核验执行、租约与关联 PR 均已处置 | 否 |
| `superseded` 已替代 | 已核验接手工单及其承接范围，旧工单已满足关闭前提，且持久化了接手工单 ID | 否 |

看板只归档这四种已持久化的状态。依赖只由所引用工单的 `merged` 结果解除。需要把依赖移交给接手工单时，必须显式改绑并等待其合入。终态工单不能原地重开或重试。继续处理同一需求时创建新工单，Issue 流水线也可在同一个 Issue 上通过新的授权代次生成新工单。旧工单及其证据可继续查询。

## 数据模型

### 现行记录与标识

| 记录 | 标识与职责 |
|---|---|
| 工单 | 项目内以 `id` 标识。记录工单的 `state`、`stage`、依赖、尝试和交付信息。SQLite 后端把工单和数据库事件保存在 `state.db`，旧文件后端把工单保存在 `queue/<id>.json` |
| 执行尝试与检查轮次 | `attempt` 标识某张工单的一次尝试，`round` 标识该尝试内的检查轮次。执行证据按工单和尝试存放 |
| Issue 调度任务 | 项目内在 `control.db` 按 `issue.key` 记录当前任务。授权代次 `generation`、Issue 修订和分配序号 `fence` 标识当前授权与分配。候选回执关联开发工单 ID、候选提交和检查证据，调度端另行关联 PR |
| 工单历史标注 | SQLite 项目可用 `board-history.json` 标注替代、另有交付记录、待补验收或结束。工单视图也会根据 Issue 和调度进度产生历史标注。标注参与控制台和监控看板的分类，工单原始状态仍取自工单记录 |

项目身份、存储位置与文件后端迁移见[存储说明](storage.md)。Issue 状态、调度任务 `state` 与工单 `state` 分别记录平台状态、调度进度和工单生命周期。一个 Issue 可以历经多个授权代次，也可以关联多张工单。

### 证据

运行 `factory storage status`，用返回的 `dir` 替换 `<state>`。`attempt` 表示第几次尝试，`round` 表示本次尝试里的检查轮次。例如首次检查失败、修复一次后通过，可依次查 `0-check.json` 和 `1-check.json`。

每次尝试的证据写入 `<state>/runs/<id>/<attempt>/`，按执行进度生成。

- `events.jsonl` 记录阶段，`workspaces.jsonl` 记录工作树，异常时查看 `error.json`。
- `<round>-<role>.json` 保存岗位原文和提交。`<round>-check.json` 与 `<round>-integration-check.json` 保存检查命令、提交、结果和截断输出。
- `policy.json` 将策略结果绑定到工单、尝试、基线、候选分支、提交和当前规格及技术任务，记录配置及检查、评审文件的摘要。引擎在放行时重验候选与集成检查的阶段、绑定和进程结果。人工决定另存 `human.json`。

Issue 流水线的[逐项验收](pipelines.md#acceptance)保存在 `<state>/acceptance/`。记录按 PR、来源分支、候选提交、集成基线、Issue 修订、就绪授权代次、分配序号和检查策略索引。记录包含重算的集成树、进程结果和适用的逐项人工实测。最终同步核对实际合并树。模型评审与返修仍使用各自的记录。

Orca 在同一目录的 `room.jsonl` 记录每次群派单的岗位、轮次、标记与可用的排程及回执标识。完整提示保存在本机临时文件，群消息只携带任务摘要、文件引用和派单标记。回执必须来自该次派单的成员会话，关联冲突即停止。

### 终态记录与一致性（目标设计）

一张工单以项目标识和工单 ID 确定。工单记录保存生命周期 `state`，执行尝试和检查轮次继续保存各自的结果。发布、补验收与同步的进度作为交付信息记录。最终态的状态事件须保存结束原因、时间、决定来源及可复核的证据引用。记录 `merged` 时须核验适用的验收和交付结果，其中 PR 合并证据须能关联仓库、目标分支、PR、受验候选和合并提交。其他最终态按实际关联保存决定与处置凭证，例如 PR 已关闭且未合并的凭证。替代事件须引用同项目接手工单及承接范围，禁止自引用或形成循环。

引擎或调度端核对工单 ID 和预期的当前状态，再按本次转换所涉及的关联核验身份。Issue 流水线涉及 Issue 时核对身份及修订，涉及授权时核对授权代次，涉及已领取任务时核对对应的分配序号 `fence`。领取前的 `planned` 或 `queued` 工单无须有分配序号。转换涉及已关联或待绑定的 PR 时须核验该 PR 与工单的交付关联。旧分配的回执不能覆盖后续状态。

SQLite 在同一个事务中写入工单终态与状态事件。远端合并、本地基线和 Issue 同步不在该事务内，各步的核验结果须可重复核对。中途失败时从已确认的结果继续。重复提交同一终态事件应幂等，冲突证据应留待核查。依赖绑定到项目内的工单 ID，或能唯一解析到该工单的不可变标识。以同一 `issue.key` 重新授权不会改变已有依赖的目标。只有该目标工单的 `merged` 已持久化后，依赖任务才可按调度条件被领取。调度任务的 `done` 不能提前放行。

看板的列表、详情、筛选和统计使用同一工单状态。历史列表由当前项目或所选项目内的最终态工单组成，当前列表由其余工单组成。替代关系、交付证据和历史执行状态可供详情查询。

### 存量工单迁移（目标设计）

由授权操作员在暂停写入并备份后先核对工单、调度记录和交付证据。旧文件后端先按[现有存储迁移流程](storage.md#migration)迁至 SQLite。作为迁移输入，已持久化的 `merged` 和 `rejected` 继续沿用原结论。对其余记录，采用 PR 交付时，先确认关联 PR 的远端合并结果，并核对它与工单、受验候选、仓库和目标分支的关联。匹配的调度任务为 `done` 或存在单独登记的交付 PR 时也须核验这些条件。采用本地交付时，核验该工单的快进结果。已核验合并的工单优先走交付路径，再按以下条件补记状态转换事件。

| 旧记录或证据 | 迁移后的工单状态 |
|---|---|
| 交付结果、验收、目标基线和适用的同步均已核验 | 写入 `merged` |
| 已核验 PR 为工单交付且已合并，待补验收或待同步 | 迁移为 `pr-open` 并记录相应待办，归入当前列表，待证据齐全后再结单 |
| 已核验针对当前候选的授权拒绝决定，或已核验所属 PR 关闭且未合并，并确认授权处置结论为拒绝交付 | 记录拒绝决定和适用的 PR 处置凭证，写入 `rejected` |
| 已核验 PR 为工单交付，且 PR 仍开放 | 迁移为 `pr-open`，在当前列表继续跟踪 PR。补验收与同步待办在确认合并后判断 |
| 有明确的接手记录，且已确认旧工单未合并 | 核验承接范围与关闭条件，写入 `superseded`，记录接手工单 ID |
| 有明确的授权取消记录，且已确认工单未合并 | 核验执行、租约和 PR 的处置结果，写入 `cancelled` |
| 只有旧历史标注，交付归属或处置原因不明确，或者证据不足或冲突 | 保留原有非终态并留在当前列表，等待核查 |

`board-history.json` 只为核对提供线索。同一 Issue 编号、较新的提交时间和单独的 PR 编号都不足以证明交接或交付。迁移须保留原工单 ID、尝试与证据。核验时分别检查终态、历史列表和依赖，重复迁移不产生重复事件。

## 扩展与平台适配

平台差异集中在插件生成、项目安装和岗位执行三个环节。共享 CLI 仍负责流程编排。插件中的 `workflow.json` 用于核对已安装的流程和岗位映射。审批建议通过独立的提供商适配器接入。

### 平台适配面

下表按职责列出扩展入口。安装后可用的文件与入口见[构建与安装](operations.md#构建与安装)。

| 模块 | 职责 |
| --- | --- |
| `src/adapters/targets.mjs` | 每个平台一个渲染器，把团队和契约渲染成该平台的原生文件，也负责安装时的文件投影 |
| `src/adapters/native.mjs` | 生成各平台原生插件描述、`package.json`、技能与侧栏入口 |
| `src/adapters/dsh.mjs` | 生成 DSH bundle 的 `cordis.patch.yml`，并通过 `dsh plugin --profile <profile> add link:<directory>` 把项目包注册进 DSH profile |
| `src/adapters/panel.mjs` | 生成 Orca 静态侧栏页面，只展示岗位、流程与常用命令，不请求宿主、不联网 |
| `src/adapters/runners.mjs` | 按 `runner` 与 `runners` 拼出各平台 CLI 调用参数 |
| `src/build.mjs` | 原生插件构建。从 `teams/<team>.json` 渲染 `dist/orca`、`dist/codex`、`dist/dsh` 每平台一个插件包，输出确定且不覆盖非本工具生成的文件 |
| `src/install.mjs` | 安装前预检与哈希记录。把临时构建出的插件包写入 `.factory/tools/<platform>/`，拒绝覆盖本地改过或未托管文件，并把写入纳入 `.factory/installs/<platform>.json` |
| `src/update.mjs` | 按安装记录更新项目平台与已绑定机器人。用当前 CLI 源码重建，或在 `--latest` 时从 npmjs 临时取得新版 CLI 后交由它继续更新。沿用安装器的预检与冲突拒绝，不创建新群 |
| `src/productivity.mjs` | 工单类型契约 `acceptance` 与 `ticketKind`、按类型验证 `--kind`。`deliveryPrompt` 为岗位拼接对应只读手册。`inspectDelivery` 对技能、MCP、README 交付做静态证据检查 |
| `src/invoke.mjs` | 写岗位与权限提示，按 `runner` 选择独立进程或 Orca 原生群，核对回复来自本次派单 |
| `src/orca.mjs` | 生成临时任务文件与派单标记，调度原生群岗位，等待并核验本次最终回复 |
| `src/adapters/orca-room-post.mjs` | 核对机器人的机主 Home 和群成员会话，请 Home 为本机器人安排一次性群自动化 |
| `src/adapters/orca-room-store.mjs` | 只读核验本机原生群的七个席位，按派单标记、自动化记录、机器人和席位匹配原始群消息中的回复 |

### 扩展一个新平台

1. 在 `src/adapters/targets.mjs` 注册平台适配器，提供返回 `{ path, content, mode }` 列表的 `render`，复用现有渲染函数和 `ctx`，不要复制 `workflow.json`。原生插件描述与技能放在 `src/adapters/native.mjs`。`src/install.mjs` 将插件包安装到 `.factory/tools/<platform>`，并调用适配器的 `project` 规划平台专属文件的安装位置。清理旧受管文件时，安装器调用 `isRoleFile` 识别该平台的岗位文件。
2. 若新平台需要自己的工作树方式，在 `src/adapters/workspace.mjs` 增加一个 `workspaceProvider` 选项，实现 `acquire` 与 `release`，不要绕开引擎自建目录。
3. 若新平台需要独立调用方式，在 `src/adapters/runners.mjs` 增加 `runner` 分支，传入角色权限与提示。模型回复只当证据，不参与流程控制。
4. 复用共享 `factory` CLI，不要把 `src/` 或 `bin/` 复制进 `dist/<platform>`。
5. 用 `factory build` 生成产物，跑 `npm run check`，再在目标项目用 `--dry-run` 预览安装。

### 审批建议提供商

`src/approval.mjs` 统一管理审批建议策略，将建议回执与审批凭证分开。审批建议提供商与平台原生提供商相互独立。工厂读取密钥后将其从环境中移除，按白名单筛选并脱敏风险指标。每次 `POST` 使用 Bearer 认证，不跟随重定向，超时为 10 秒，响应大小上限为 64 KiB。`src/system-one.mjs` 保留旧接口。

按以下步骤为[审批建议](operations.md#审批建议)接入新提供商。

1. 在 `src/adapters/approval/` 新建适配器。固定接口地址 `endpoint`，使用不含用户名、密码、查询或片段的 HTTPS URL。`keyEnv` 必须是该提供商独占的环境变量名，以大写字母开头，仅含大写字母、数字或下划线，并以 `_API_KEY` 结尾。
2. 实现 `build(model, state)` 构造请求体，用 `parse(json)` 校验该提供商的响应并返回 `{ model, probability }`。格式兼容时可复用 `noul.mjs`。
3. 在 `src/adapters/approval/registry.mjs` 静态注册可信适配器。项目配置只能选择已注册的提供商，不能指定外部 URL 或加载脚本。

### 工单生命周期的扩展边界（目标设计）

增加执行平台或交付适配器时，沿用[工单状态图与归档规则](#工单状态图目标设计)。适配器返回引擎和调度端所需的执行结果或交付凭证。适配器自身的状态可供排障，工单的最终态由负责该转换的引擎或调度端核验并写入。
