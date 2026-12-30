# 三条生产线如何交接工单

<a href="pipelines.md">简体中文</a> · <a href="pipelines.en.md">English</a>

**工单显示 `planned`，却没有人开始写代码？** 在启用 `pipelines` 的项目里，这是需求线的终点。接下来要找到这张工单发布的 Issue，确认授权人已经标记就绪，再查看开发调度器有没有领到它。软件工厂仓库采用这种方式。没有该配置的项目请看[单队列运行手册](operations.md)。

| 你手上的编号 | 在哪里查 | 这一段何时结束 |
|---|---|---|
| 本地工单，如 `APP-128` | `factory spec show APP-128` | 需求线发布 Issue，记下远端编号 |
| Issue 编号 | `factory pipeline status` 的 `key`、`state`、`reason` | 开发线复验候选，提交拉取请求（PR）或合并请求（MR） |
| PR 或 MR 编号 | 远端检查、审批和交付扫描结果 | 交付线核实合并结果已进入本地基线，关联任务变为 `done` |

[配置项目](#setup) · [授权开发](#ready) · [确认交付](#deliver) · [恢复任务](#recovery) · [多机部署](#workers)

<a id="setup"></a>

## 从单项目启用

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

### 工厂仓库自身的开发范围

岗位会在规划、实现和返修前收到项目的路径限制。引擎仍按实际差异执行检查。命中 `protectedPaths` 的改动会在创建 PR 前被拦截，人工评审不能解除这项限制。

本仓库在共享配置 `.factory/config.json` 的 `merge.humanPaths` 中列出了 CLI 入口和部分需求、开发源码。工厂可以为这些改动创建 PR。交付要求独立审查人批准当前提交。作者和交付账号的普通批准不计入，Owner 自审例外见下文。适配器目录、调度器、合并策略和审批模块仍受保护。本仓库把单次岗位执行上限设为 90 分钟，其他项目的默认值不变。

本仓库开启了 `pipelines.delivery.reviewEvidence`。评审逐项记录候选的观察和缺口。缺项、未实现、格式错误或中高严重度发现进入返修，额度耗尽后停止。确需真人环境的检查必须说明未验证范围。交付扫描另行核验[逐项验收记录](#acceptance)。

GitHub 项目显式启用 `pipelines.delivery.ownerSelfReview` 后，若 PR 作者本人是已登记的操作员，也是个人仓库所有者或组织的在任 Owner，可在 Files changed 提交 Comment 类型的审查，正文只写 `factory:owner-approve <head>`。必须由本人核对并填写当前 40 位提交号。普通评论、旧提交和仓库管理员权限不足以满足条件。仅核对作者最后一份审查。GitHub 原生批准数量、未解决讨论、保护路径和必需检查仍然生效。

<a id="ready"></a>

## 从 Issue 到开发任务

**先确定需求来源。** `factory planning run` 与 `factory run` 都会执行[规格检查](specification.md)，发布 Issue 后该工单停在 `planned`。持续接收新需求用 `factory planning run --watch`。也可以在平台上直接创建 Issue，写明标题，并参照下面的正文。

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

**再由授权人标记就绪。** 只有 `operators` 中的人员可以在定稿后添加 `factory:ready`。标题、正文或分派条件有变时，移除标签，重新核对后再添加。仅看标签是否存在，无法确认这次授权仍然有效。

| 运行方式 | 做什么 | 如何确认 |
|---|---|---|
| 先看分配条件 | 没有常驻调度器时运行 `factory scan` 刷新本地记录 | 用 `factory pipeline status` 查看快照，未获授权时看阻断原因 |
| 执行一批 | `factory development run` 扫描并执行一批，可写入远端 | 查分配的团队、提交和请求编号 |
| 持续开发 | `factory start` 持续扫描和调度 | 另开终端查看状态。需求线独立运行 |

<a id="deliver"></a>

## 合并后为什么依赖还在等

启用交付写入前先评估分支保护，再将顶层 `delivery.autoMerge` 设为 `true` 并提交。随后常驻进程会轮询交付。**`factory delivery scan` 会实际推进一次交付**，可能写入远端。

1. **授权与检查。** 包括人工创建的请求在内，授权人都要添加 `factory:merge`。工厂核对候选提交、基线、保护规则、持续集成（CI）结果和平台审批。启用结构化评审的工厂 PR 还须通过逐项验收。其他请求按平台能力使用合并队列或串行交付。
2. **风险复核。** `pipelines.delivery.escalation` 可选 `none`、`decision` 或 `agent`。决策服务复用 `approval`，达到阈值时转人工。超时或无效响应也转人工。相同候选、基线和策略可复用结论。建议只能增加复核要求，无法放宽原有规则。
3. **失败修复。** 只有已登记的工厂分支在 CI 失败且同时获得合并和 `factory:repair` 授权时才自动修复。推送前重做检查和评审，核对远端版本。人工请求、冲突、授权变化或额度耗尽都会停止自动修复。
4. **同步基线。** 出现 `awaiting-base` 时，先在调度端的基线分支执行 `git pull --ff-only`，再等下一次交付扫描。合并进入基线、适用的验收通过且 Issue 完成同步后，关联任务才会变为 `done`，依赖它的任务才能被领取。

<a id="acceptance"></a>

### 核验逐项验收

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

### 在原 PR 上补做验收

对开启结构化评审的 GitHub 项目，操作员确认 Issue 仍就绪且内容未变，为已登记的候选 PR 添加 `factory:merge` 和 `factory:repair`。调度端同步可信基线后，执行 `factory pipeline repair <PR> <head> <path>`。使用权限为 0600 的私有文件，写明验收缺口和复现方式，勿写入凭据。此命令也适用于 CI 已通过的候选。返修经独立授权，可为缺验收记录的 PR 修出新候选。交付前须核验新候选的逐项验收。

返修岗位在独立工作树合入基线并处理冲突，复测和独立评审通过才可快进原分支。默认最多三轮，可用 `pipelines.delivery.reviewRounds` 设为 1 至 5。新提交需重新检查和审查。若只通过 GitHub 同步了基线，工厂核对双亲与本地重算的无冲突合并树，额外编辑或变基不视为基线同步。

本地测试失败时，检查记录最多保留十个能够匹配已跟踪测试文件的位置，并传给下一轮返修。不保存断言内容和原始输出。轮次耗尽后，命令返回本地候选提交 `checkpoint`。操作员核对检查结果并更新反馈后，可在原命令后追加 `--resume <SHA>`。仅接受该 PR 同一远端提交下已检查的本地返修提交。工厂在新工作树合入最新基线，不继承未提交改动、检查结论或审查许可。新一轮仍须核验授权、检查改动范围、复测并独立评审。

### 维护者提案

常规 `protectedPaths` 不变。仅当已合并的项目治理配置 `pipelines.delivery.maintenanceProposal` 同时指定 GitHub PR、来源提交、Issue、Owner 和精确文件清单，操作员才能在续修命令上追加 `--maintenance`。清单只能从发布、远端交接、返修与规格说明的固定文件中选择，不接受目录或通配符。`teams/standard.json` 只允许更新 `spec` 和 `tech` 的 `description`。引擎会比对其余字段，拒绝提示词或其他岗位变更。不得改变授权、保护或交付规则。操作员须保持原有两个标签有效，内容、分支、基线或授权发生变化时停止并核对。

清单中的 `src/shared-skills.mjs` 和 `src/adapters/targets.mjs` 只允许原位调整四处规格流程说明，以及在 CLI 类型清单末尾追加 research。引擎核对原文所在行、纯文本格式、只读约束和派单格式优先规则，拒绝表达式、换行、权限和其他生成逻辑变更。Owner 仍须核对说明含义和生成结果。

维护者提案必须由工厂产生，只有与原始授权、候选、检查和独立评审回执相符的提交才可进入交付。指定 Owner 必须亲自按上文方式对本次提交自审。普通审批、旧审查或标签不替代该确认。平台检查和阻塞意见继续生效。当前授权仅限 #33，其他 PR 仍按项目保护规则处理。

<a id="recovery"></a>

## 按开发任务状态排障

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

## 多机与恢复

同一项目只运行一个调度端。所有机器连接该实例，禁止各自启动独立调度器抢同一需求池。`control.db` 保存领取、心跳、代次和候选。在 `factory storage status` 指向的持久目录备份，切换主机前停旧实例。没有跨调度器的分布式锁。

调度端使用 `factory start --scheduler --roster /private/workers.json`。名册为对象数组，每项包含 `id`、`token` 和 `teams`，团队结构同项目配置，令牌应为独立生成的长随机值。客户端默认回环示例为 `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`。名册、令牌和私钥使用库外绝对路径及 `0600` 权限。跨机指定 `--host`、`--cert` 和 `--key` 并通过 HTTPS 连接。

仅接入可信机器与代码。原生工作树无法隔离系统权限。调度端从单提交补丁重建候选，传输包应小于 1 MiB。发布前调度端还要在独立工作树中重新检查和评审，因此也需要安装对应的运行器。

## 观测与验收

使用 `factory context` 读取索引，`factory knowledge read 1 path/to/detail.md` 按需读取第一个知识源中的内容。设置 `OTEL_EXPORTER_OTLP_ENDPOINT` 指向 OTLP/HTTP 接收端。为 `factory web` 设置 `FACTORY_PROMETHEUS_URL` 后，[工厂监控](operations.md#web)会额外显示后端最近 48 小时的阶段执行总量。后端需将增量转为累计值。同一后端的多个项目会汇总，未知用量留空。

验收时分别测试正常接收和接收端不可达的情况。遥测可用于比较耗时和样本覆盖，不能决定是否合并。分析方法见[复盘与演进](evolution.md)。
