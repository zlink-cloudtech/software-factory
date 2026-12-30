# 软件工厂架构

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[概述](#概述) · [总体架构](#总体架构) · [关键流程](#关键流程) · [Issue 流水线](#pipelines) · [数据模型](#数据模型) · [扩展与平台适配](#扩展与平台适配)

## 概述

软件工厂通过共享的 `factory` CLI 编排规格、开发、独立检查和交付。项目可以运行单队列，也可以通过 Issue 把需求、开发和交付分成三条生产线。两种方式共用规格检查和开发能力，交接点和完成凭证各有定义。

本文面向维护者和扩展者，说明组件职责、工单流转、持久化边界和平台适配。追踪一张 Issue 时，可从[三条生产线的交接表](#pipelines)查到下一步所需的授权和凭证。

标为「目标设计」的章节描述工单终态归档方案。现行 Issue 流水线以调度任务的 `done` 解除依赖。目标设计改为核验所依赖工单的 `merged` 状态。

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

控制台刷新时只读取工单摘要，打开详情时再查询单张工单。独立监控看板按时段读取汇总指标，按页获取派单明细。两端共用本机只读接口，保留 `/api/board` 供旧客户端读取完整快照。可单独将监控入口指向外部看板，参见[监控数据来源](#monitoring)。

### 本机进程锁

单队列、流水线调度和存储维护共用[进程锁](../src/process-lock.mjs)。获取锁时用符号链接一次写入 PID 和随机标识。回收前核验持有者和同一把锁的回收者均已退出，存活或无法确认退出的进程仍受保护。短 SQLite 写事务串行化回收，事务随进程退出释放。回收时以原子重命名替换持有者并消耗回收标记，所以回收中断后下一次调用可以重试。Git 关联工作树共用 Git 公共目录中的回收互斥文件。

### 阶段与权限

[团队模板](../teams/standard.json)定义岗位职责。[流程契约](../src/contract.mjs)用 `WORKFLOW` 说明阶段顺序，`permissionFor` 给出岗位权限，`botMap` 提供默认名称。使用 `factory workflow` 可以查看当前模板的映射。

- **规格阶段只读。** 即使调用修复岗处理 `spec-fix`，它也只能返回修订后的规格。能否进入开发取决于[规格检查](../src/spec-schema.mjs)和项目的交付方式。
- **引擎负责提交。** 只有代码阶段的 `build` 和 `repair` 能写获派工作树。岗位不得提交或切换分支。引擎检查分支、HEAD 和只读工作树是否干净。
- **评审和审批分开。** `review` 记录疑点。名称为 `approve` 的岗位没有审批权，能按需整理证据。生产线启用建议时也只能[提高复核要求](#deliver)。

### 终态归档的组件职责（目标设计）

引擎和流水线调度端分别核验自己负责的流转，并经工单存储提交状态与事件。工单记录是看板生命周期的权威来源。调度任务、Git 和 Issue 平台为状态转换提供证据，看板从已持久化的工单状态判断归档资格。执行端与评审岗位只提交执行结果或证据。需要人工决定时，由授权操作员作出决定，再由引擎或流水线调度端核验并持久化对应的状态转换。

## 关键流程

### 流程核心

```mermaid
flowchart TD
    S["Specification verified"] -->|Single queue| W["Implement, check and review"]
    W --> G["Apply policy and integrate serially"]
    G -->|Fast-forward or merge PR and sync| M["Ticket: merged"]
    S -->|Planning| P["Publish Issue. Ticket: planned"]
    P --> I["Operator grants factory:ready"]
    I -->|Development| C["Lease job, implement and submit candidate"]
    C --> R["Scheduler verifies candidate and links PR or MR"]
    R -->|Delivery| D["Verify merge grant, checks and acceptance"]
    D --> B["Verify merge and sync base and Issue"]
    B --> T["Job: done"]
```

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
- 重启后可恢复持久化合并队列，释放旧工作树前须核对原进程和分配记录。工作树不隔离系统权限，人工审批前就可能执行候选代码。

### 独立修复

候选 `check` 的失败证据交给 `repair`。启用结构化评审时，引擎核验评审岗位提供的证据，并将门禁确认的问题纳入同一返修预算。评审岗位提供观察和证据，返修由引擎门禁触发。修复后，引擎提交改动并在新工作树重新验证。达到 `maxRepairs` 后仍未通过则进入 `held`。修复由独立岗位复审。

Codex 和 DSH 每次调用启动独立进程。Orca 通过不同机器人隔离岗位，同一岗位跨工单和轮次复用固定群成员会话。每次派单都要重新核对工单与工作树，不能假设会话上下文已清空。

**失败发生的位置决定了恢复办法。** 空实现、空修复或全部还原会触发 `NO_CHANGES`。候选检查可以触发修复，集成冲突或集成检查失败则进入 `held`。运行器异常通常进入 `failed`。重试前先核对[执行证据](#证据)。生产线的远端 CI 修复另需[修复授权](#deliver)。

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

<a id="pipelines"></a>

## Issue 流水线

启用 `pipelines` 后，需求线通过 Issue 移交规格，开发线通过 PR 或 MR 移交候选，交付线核实验收、合并和同步结果。需求工单停在 `planned` 时，Issue 已发布。开发调度器还要核验就绪授权、依赖和团队容量。

| 生产线 | 查询依据 | 交接条件 |
|---|---|---|
| 需求 | 按本地工单号查询，例如 `factory spec show APP-128` | 发布 Issue 并记录远端编号 |
| 开发 | 用 Issue 编号对照 `factory pipeline status` 的 `key`、`state`、`reason` | 调度端复验候选并关联 PR 或 MR |
| 交付 | 按 PR 或 MR 编号查看远端检查、审批和交付扫描结果 | 合并结果已进入本地基线，适用的验收通过且 Issue 已同步，调度任务进入 `done` |

[配置项目](#setup) · [授权开发](#ready) · [确认交付](#deliver) · [逐项验收](#acceptance) · [恢复任务](#recovery) · [多机部署](#workers) · [监控](#monitoring)

<a id="setup"></a>

### 项目配置与信任边界

在专用的可信克隆中，把下列字段合入 `.factory/config.json`，保留原有基线、检查和保护路径。换成自己的仓库和操作员账号。GitLab 项目把两个提供商都设为 `glab`。省略 `pipelines.teams` 时沿用项目团队。

~~~json
{
  "issues": {"provider": "gh"},
  "delivery": {"mode": "pull-request", "autoMerge": false},
  "pipelines": {
    "provider": "gh", "repository": "example/project",
    "operators": ["release-owner"], "readiness": "manual", "pollSeconds": 60,
    "delivery": {"escalation": "none"},
    "teams": [{"name":"web","agent":"codex","capacity":1,"capabilities":["js"]}]
  }
}
~~~

示例中的 `autoMerge` 为 `false`。开发线仍能推送分支、创建请求和更新标签。交付扫描需要另行开启。轮询间隔 `pollSeconds` 默认 60 秒，可设为 5 到 3600 秒。

启动前确认以下三项。

1. 项目策略已提交到 `baseBranch`。工作树干净，`origin` 的拉取和推送地址都指向配置的 github.com 或 gitlab.com 仓库。策略变化后先停止服务，同步各克隆再重启。
2. 运行 `git pull --ff-only` 同步基线。如果无法快进，先核对分支差异，保留本地修改。
3. 预建授权标签 `factory:ready`、`factory:merge`、`factory:repair`，以及状态标签 `factory:in-progress`、`factory:in-review`、`factory:blocked`、`factory:merged`。

#### 工厂仓库自身的开发范围

岗位会在规划、实现和返修前收到项目的路径限制。引擎仍按实际差异执行检查。命中 `protectedPaths` 的改动会在创建 PR 前被拦截，人工评审不能解除这项限制。

本仓库在共享配置 `.factory/config.json` 的 `merge.humanPaths` 中列出了 CLI 入口和部分需求、开发源码。工厂可以为这些改动创建 PR。交付要求独立审查人批准当前提交。作者和交付账号的普通批准不计入，Owner 自审例外见下文。适配器目录、调度器、合并策略和审批模块仍受保护。本仓库把单次岗位执行上限设为 90 分钟，其他项目的默认值不变。

本仓库开启了 `pipelines.delivery.reviewEvidence`。评审逐项记录候选的观察和缺口。缺项、未实现、格式错误或中高严重度发现进入返修，额度耗尽后停止。确需真人环境的检查必须说明未验证范围。交付扫描另行核验[逐项验收记录](#acceptance)。

GitHub 项目显式启用 `pipelines.delivery.ownerSelfReview` 后，若 PR 作者本人是已登记的操作员，也是个人仓库所有者或组织的在任 Owner，可在 Files changed 提交 Comment 类型的审查，正文只写 `factory:owner-approve <head>`。必须由本人核对并填写当前 40 位提交号。普通评论、旧提交和仓库管理员权限不足以满足条件。仅核对作者最后一份审查。GitHub 原生批准数量、未解决讨论、保护路径和必需检查仍然生效。

<a id="ready"></a>

### 需求发布与开发授权

规划阶段用 `factory context` 读取索引，`factory knowledge read 1 path/to/detail.md` 按需读取第一个知识源中的内容。

`factory planning run` 与 `factory run` 都会执行[规格检查](../src/spec-schema.mjs)，发布 Issue 后该工单停在 `planned`。持续接收新需求用 `factory planning run --watch`。也可以在平台上直接创建 Issue，写明标题，并参照下面的正文。

~~~text
Type: feat
Goal: Let store staff find orders by date
Scope: Add a date range to the order list
Acceptance: A one-day range includes all orders placed that day
Priority: P1
Team: web
Capabilities: js
Depends on: none
~~~

示例指定了上面配置的团队及能力。优先级从 `P0` 到 `P3`，默认 `P2`。有依赖时填写同一仓库的编号，如 `#12, #19`。一张 Issue 对应一个开发任务，任务内部可以再拆分。

只有 `operators` 中的人员可以在定稿后添加 `factory:ready`。标题、正文或分派条件有变时，移除标签，重新核对后再添加。仅看标签是否存在，无法确认这次授权仍然有效。

| 运行方式 | 做什么 | 如何确认 |
|---|---|---|
| 先看分配条件 | 没有常驻调度器时运行 `factory scan` 刷新本地记录 | 用 `factory pipeline status` 查看快照，未获授权时看阻断原因 |
| 执行一批 | `factory development run` 扫描并执行一批，可写入远端 | 查分配的团队、提交和请求编号 |
| 持续开发 | `factory start` 持续扫描和调度 | 另开终端查看状态。需求线独立运行 |

<a id="deliver"></a>

### 交付门禁与依赖解除

[交付扫描](../src/delivery.mjs)按候选提交核验授权与检查结果。启用交付写入前先评估分支保护，再将顶层 `delivery.autoMerge` 设为 `true` 并提交。随后常驻进程会轮询交付。**`factory delivery scan` 会实际推进一次交付**，可能写入远端。

1. **授权与检查。** 包括人工创建的请求在内，授权人都要添加 `factory:merge`。工厂核对候选提交、基线、保护规则、持续集成（CI）结果和平台审批。启用结构化评审的工厂 PR 还须通过逐项验收。其他请求按平台能力使用合并队列或串行交付。
2. **风险复核。** `pipelines.delivery.escalation` 可选 `none`、`decision` 或 `agent`。决策服务复用 `approval`，达到阈值时转人工。超时或无效响应也转人工。相同候选、基线和策略可复用结论。建议只能增加复核要求，无法放宽原有规则。
3. **失败修复。** 只有已登记的工厂分支在 CI 失败且同时获得合并和 `factory:repair` 授权时才自动修复。推送前重做检查和评审，核对远端版本。人工请求、冲突、授权变化或额度耗尽都会停止自动修复。
4. **同步基线。** 出现 `awaiting-base` 时，先在调度端的基线分支执行 `git pull --ff-only`，再等下一次交付扫描。出现 `awaiting-acceptance` 时，按[逐项验收](#acceptance)核对实际合并树的证据。合并进入基线、适用的验收通过且 Issue 完成同步后，关联任务才会变为 `done`，依赖它的任务才能被领取。

<a id="acceptance"></a>

#### 逐项验收

对启用 `pipelines.delivery.reviewEvidence` 的已登记工厂 PR，先核对 `factory pipeline status` 中的 PR、`head` 和 Issue `revision`，并同步受保护的目标分支。交付扫描会为配置了验收命令的新候选取证。也可运行 `factory pipeline acceptance <PR> <head> <base> <Issue revision>` 补证或重跑。引擎重算集成树，在独立工作树实际执行工程检查和逐项验收命令，记录进程退出结果。验收编号用单独的条目声明，例如 `- AC1: Export contains all order columns`。未编号的验收条件归入 `scope`。

自动验收命令由操作者在受信基线的 `.factory/config.json` 登记。顶层 `acceptanceChecks` 按 Issue `key` 查找，每个条目包含 `revision` 和 `criteria`，后者以验收编号为键、命令参数数组为值。例如 `"criteria": {"AC1": ["node", "--test", "test/order-export.test.mjs"]}`。操作者须确认命令的实际断言覆盖相应验收。未配置命令的条目需要项目授权操作员实测。实测后追加 `--verified AC2 --reason '<action and observed result>'`，在本机交互终端确认。每个人工记录绑定本次候选、需求和基线。自动验收命令失败时，重新修复验证是该条目的恢复路径。

| 证据状态 | 工厂处理 |
|---|---|
| 当前候选、Issue 修订和集成基线的全部验收已通过 | 可继续接受平台检查和合并授权核验 |
| 工程检查或专项命令失败 | 阻断，根据失败项修复后重验 |
| 缺验收、待人工或候选、基线已变 | 等待补证。原 PR 可在授权有效时补证或返修 |
| Issue 修订或就绪授权变化 | 停止交付，由操作员重新确认需求并标记就绪 |
| 平台要求合并队列或合并列车 | 由操作员在平台处理队列，合并后补验实际结果。交付扫描无法用固定基线的凭证验证未来的组合树 |
| 远端已合并，实际合并树缺证据 | 保留待验收和依赖阻断。同步包含合并的本地基线，用合并提交的第一父提交作为 `<base>` 补证 |

单队列项目可为工单 ID 配置同样的 `acceptanceChecks`，`revision` 使用 `planning.gate.digest`，配置一个工单时须覆盖其全部规格验收编号。引擎在候选和集成阶段执行这些命令。旧的 `merge-queued` 工单缺少规格、技术任务或当前检查回执时会被拦截，可用 `factory retry` 按当前规则重新取证。

#### 在原 PR 上补做验收

对开启结构化评审的 GitHub 项目，操作员确认 Issue 仍就绪且内容未变，为已登记的候选 PR 添加 `factory:merge` 和 `factory:repair`。调度端同步可信基线后，执行 `factory pipeline repair <PR> <head> <path>`。使用权限为 0600 的私有文件，写明验收缺口和复现方式，勿写入凭据。此命令也适用于 CI 已通过的候选。返修经独立授权，可为缺验收记录的 PR 修出新候选。交付前须核验新候选的逐项验收。

返修岗位在独立工作树合入基线并处理冲突，复测和独立评审通过才可快进原分支。默认最多三轮，可用 `pipelines.delivery.reviewRounds` 设为 1 至 5。新提交需重新检查和审查。若只通过 GitHub 同步了基线，工厂核对双亲与本地重算的无冲突合并树，额外编辑或变基不视为基线同步。

本地测试失败时，检查记录最多保留十个能够匹配已跟踪测试文件的位置，并传给下一轮返修。不保存断言内容和原始输出。轮次耗尽后，命令返回本地候选提交 `checkpoint`。操作员核对检查结果并更新反馈后，可在原命令后追加 `--resume <SHA>`。仅接受该 PR 同一远端提交下已检查的本地返修提交。工厂在新工作树合入最新基线，不继承未提交改动、检查结论或审查许可。新一轮仍须核验授权、检查改动范围、复测并独立评审。

#### 维护者提案

常规 `protectedPaths` 不变。仅当已合并的项目治理配置 `pipelines.delivery.maintenanceProposal` 同时指定 GitHub PR、来源提交、Issue、Owner 和精确文件清单，操作员才能在续修命令上追加 `--maintenance`。清单只能从发布、远端交接、返修与规格说明的固定文件中选择，不接受目录或通配符。`teams/standard.json` 只允许更新 `spec` 和 `tech` 的 `description`。引擎会比对其余字段，拒绝提示词或其他岗位变更。不得改变授权、保护或交付规则。操作员须保持原有两个标签有效，内容、分支、基线或授权发生变化时停止并核对。

清单中的 `src/shared-skills.mjs` 和 `src/adapters/targets.mjs` 只允许原位调整四处规格流程说明，以及在 CLI 类型清单末尾追加 research。引擎核对原文所在行、纯文本格式、只读约束和派单格式优先规则，拒绝表达式、换行、权限和其他生成逻辑变更。Owner 仍须核对说明含义和生成结果。

维护者提案必须由工厂产生，只有与原始授权、候选、检查和独立评审回执相符的提交才可进入交付。指定 Owner 必须亲自按上文方式对本次提交自审。普通审批、旧审查或标签不替代该确认。平台检查和阻塞意见继续生效。当前授权仅限 #33，其他 PR 仍按项目保护规则处理。

<a id="recovery"></a>

### 调度状态与故障恢复

**CI 没有拿到运行器。** 已获合并授权的 GitHub PR 若有必需检查被取消、其余必需检查通过，交付扫描会核对当前工作流、提交、分支和 PR。只有 GitHub Actions 明确报告未分配到托管运行器、没有步骤执行且工作流已失败，才会重跑该作业。多项取消时，还须确认同一轮中所有未成功的作业都符合这些条件。普通取消和测试失败不走此路径。每个作业最多提交一次重试，每个 PR 的同一提交最多重试三个作业。出现 `retry-unconfirmed` 时先到 Actions 核对新一轮运行，避免重复提交。

读取 `factory pipeline status`。其中 `key` 标识任务，`fence` 标识本次分配。即使任务编号相同，过期的分配也不能提交结果。

| 状态 | 优先检查 |
|---|---|
| `held` | 读 `reason`，检查 Issue 内容、授权人及授权时间 |
| `queued` | 前置任务是否完成，团队、能力、空闲名额和基线是否匹配 |
| `leased` | 执行端已领取，核对心跳和工作树，避免重复执行 |
| `candidate` | 核对复验结果和 `pr`。已关联请求时到远端确认状态 |
| `quarantined` | 租约过期、复验失败或执行结果不明时，先核对工作树、提交及远端请求 |

当 Issue 同时标有 `factory:ready` 和 `factory:blocked` 时，先核对本次执行。控制台的工单详情能标出受保护路径拦截和实现阶段超时，隐藏具体路径和原始错误。在执行端用 `factory status` 核对本次工单，再检查保留的工作树。若任务必须改动 `protectedPaths` 中的文件，请交由维护者处理。若执行超时，先确认原进程已退出。

需要人工恢复时先停止调度器。只有 `quarantined` 或 `candidate` 任务可以按当前分配执行 `factory pipeline retry <key> <fence>` 或 `factory pipeline cancel <key> <fence>`。重试要求授权仍有效且未关联 PR。远端写入结果不明时先核实，避免重复提交。

<a id="workers"></a>

### 多机调度与租约

同一项目只运行一个调度端。所有机器连接该实例，禁止各自启动独立调度器抢同一需求池。`control.db` 保存领取、心跳、代次和候选。在 `factory storage status` 指向的持久目录备份，切换主机前停旧实例。没有跨调度器的分布式锁。

调度端使用 `factory start --scheduler --roster /private/workers.json`。名册为对象数组，每项包含 `id`、`token` 和 `teams`，团队结构同项目配置，令牌应为独立生成的长随机值。客户端默认回环示例为 `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`。名册、令牌和私钥使用库外绝对路径及 `0600` 权限。跨机指定 `--host`、`--cert` 和 `--key` 并通过 HTTPS 连接。

仅接入可信机器与代码。原生工作树无法隔离系统权限。调度端从单提交补丁重建候选，传输包应小于 1 MiB。发布前调度端还要在独立工作树中重新检查和评审，因此也需要安装对应的运行器。

<a id="monitoring"></a>

### 监控数据来源

设置 `OTEL_EXPORTER_OTLP_ENDPOINT` 指向 OTLP/HTTP 接收端。为 `factory web` 设置 `FACTORY_PROMETHEUS_URL` 后，[工厂监控](#工厂查询服务)会额外显示后端最近 48 小时的阶段执行总量。后端需将增量转为累计值。同一后端的多个项目会汇总，未知用量留空。

验收时分别测试正常接收和接收端不可达的情况。遥测可用于比较耗时和样本覆盖，不能决定是否合并。

## 数据模型

### 现行记录与标识

| 记录 | 标识与职责 |
|---|---|
| 工单 | 项目内以 `id` 标识。记录工单的 `state`、`stage`、依赖、尝试和交付信息。SQLite 后端把工单和数据库事件保存在 `state.db`，旧文件后端把工单保存在 `queue/<id>.json` |
| 执行尝试与检查轮次 | `attempt` 标识某张工单的一次尝试，`round` 标识该尝试内的检查轮次。执行证据按工单和尝试存放 |
| Issue 调度任务 | 项目内在 `control.db` 按 `issue.key` 记录当前任务。授权代次 `generation`、Issue 修订和分配序号 `fence` 标识当前授权与分配。候选回执关联开发工单 ID、候选提交和检查证据，调度端另行关联 PR |
| 工单历史标注 | SQLite 项目可用 `board-history.json` 标注替代、另有交付记录、待补验收或结束。工单视图也会根据 Issue 和调度进度产生历史标注。标注参与控制台和监控看板的分类，工单原始状态仍取自工单记录 |

Issue 状态、调度任务 `state` 与工单 `state` 分别记录平台状态、调度进度和工单生命周期。一个 Issue 可以历经多个授权代次，也可以关联多张工单。

### 证据

运行 `factory storage status`，用返回的 `dir` 替换 `<state>`。`attempt` 表示第几次尝试，`round` 表示本次尝试里的检查轮次。例如首次检查失败、修复一次后通过，可依次查 `0-check.json` 和 `1-check.json`。

每次尝试的证据写入 `<state>/runs/<id>/<attempt>/`，按执行进度生成。

- `events.jsonl` 记录阶段，`workspaces.jsonl` 记录工作树，异常时查看 `error.json`。
- `<round>-<role>.json` 保存岗位原文和提交。`<round>-check.json` 与 `<round>-integration-check.json` 保存检查命令、提交、结果和截断输出。
- `policy.json` 将策略结果绑定到工单、尝试、基线、候选分支、提交和当前规格及技术任务，记录配置及检查、评审文件的摘要。引擎在放行时重验候选与集成检查的阶段、绑定和进程结果。人工决定另存 `human.json`。

Issue 流水线的[逐项验收](#acceptance)保存在 `<state>/acceptance/`。记录按 PR、来源分支、候选提交、集成基线、Issue 修订、就绪授权代次、分配序号和检查策略索引。记录包含重算的集成树、进程结果和适用的逐项人工实测。最终同步核对实际合并树。模型评审与返修仍使用各自的记录。

<a id="orca-run"></a>

Orca 在每次尝试目录的 `room.jsonl` 记录每次群派单的岗位、轮次、标记与可用的排程及回执标识。完整提示保存在本机临时文件，群消息只携带任务摘要、文件引用和派单标记。回执必须来自该次派单的成员会话，关联冲突即停止。排程异常时，先对照派单记录、Orca 原生自动化记录与群消息，确认旧排程已停止，避免重复派单。

### 终态记录与一致性（目标设计）

一张工单以项目标识和工单 ID 确定。工单记录保存生命周期 `state`，执行尝试和检查轮次继续保存各自的结果。发布、补验收与同步的进度作为交付信息记录。最终态的状态事件须保存结束原因、时间、决定来源及可复核的证据引用。记录 `merged` 时须核验适用的验收和交付结果，其中 PR 合并证据须能关联仓库、目标分支、PR、受验候选和合并提交。其他最终态按实际关联保存决定与处置凭证，例如 PR 已关闭且未合并的凭证。替代事件须引用同项目接手工单及承接范围，禁止自引用或形成循环。

引擎或调度端核对工单 ID 和预期的当前状态，再按本次转换所涉及的关联核验身份。Issue 流水线涉及 Issue 时核对身份及修订，涉及授权时核对授权代次，涉及已领取任务时核对对应的分配序号 `fence`。领取前的 `planned` 或 `queued` 工单无须有分配序号。转换涉及已关联或待绑定的 PR 时须核验该 PR 与工单的交付关联。旧分配的回执不能覆盖后续状态。

SQLite 在同一个事务中写入工单终态与状态事件。远端合并、本地基线和 Issue 同步不在该事务内，各步的核验结果须可重复核对。中途失败时从已确认的结果继续。重复提交同一终态事件应幂等，冲突证据应留待核查。依赖绑定到项目内的工单 ID，或能唯一解析到该工单的不可变标识。以同一 `issue.key` 重新授权不会改变已有依赖的目标。只有该目标工单的 `merged` 已持久化后，依赖任务才可按调度条件被领取。调度任务的 `done` 不能提前放行。

看板的列表、详情、筛选和统计使用同一工单状态。历史列表由当前项目或所选项目内的最终态工单组成，当前列表由其余工单组成。替代关系、交付证据和历史执行状态可供详情查询。

### 存量工单迁移（目标设计）

由授权操作员在暂停写入并备份后先核对工单、调度记录和交付证据。旧文件后端先按[存储管理模块](../src/storage-admin.mjs)的迁移流程迁至 SQLite。作为迁移输入，已持久化的 `merged` 和 `rejected` 继续沿用原结论。对其余记录，采用 PR 交付时，先确认关联 PR 的远端合并结果，并核对它与工单、受验候选、仓库和目标分支的关联。匹配的调度任务为 `done` 或存在单独登记的交付 PR 时也须核验这些条件。采用本地交付时，核验该工单的快进结果。已核验合并的工单优先走交付路径，再按以下条件补记状态转换事件。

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

下表按职责列出扩展入口。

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

按以下步骤为审批建议接入新提供商。

1. 在 `src/adapters/approval/` 新建适配器。固定接口地址 `endpoint`，使用不含用户名、密码、查询或片段的 HTTPS URL。`keyEnv` 必须是该提供商独占的环境变量名，以大写字母开头，仅含大写字母、数字或下划线，并以 `_API_KEY` 结尾。
2. 实现 `build(model, state)` 构造请求体，用 `parse(json)` 校验该提供商的响应并返回 `{ model, probability }`。格式兼容时可复用 `noul.mjs`。
3. 在 `src/adapters/approval/registry.mjs` 静态注册可信适配器。项目配置只能选择已注册的提供商，不能指定外部 URL 或加载脚本。

### 工单生命周期的扩展边界（目标设计）

增加执行平台或交付适配器时，沿用[工单状态图与归档规则](#工单状态图目标设计)。适配器返回引擎和调度端所需的执行结果或交付凭证。适配器自身的状态可供排障，工单的最终态由负责该转换的引擎或调度端核验并写入。
