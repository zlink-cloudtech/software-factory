# 软件工厂架构

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

[概述](#context) · [总体架构](#components) · [关键流程](#flows) · [数据模型](#data) · [接口设计](#interfaces) · [风险与措施](#risks)

**图表索引** · [可编辑的 draw.io 图源](architecture.drawio)

| 页码 | 图名 | 所在章节 |
| --- | --- | --- |
| 01 | [系统边界](images/01-System-boundary.png) | [概述](#context) |
| 02 | [模块依赖](images/02-Module-dependencies.png) | [总体架构](#components) |
| 03 | [调度端与执行端](images/03-Scheduler-and-workers.png) | [调度与执行端](#workers) |
| 04 | [单队列状态转换](images/04-Single-queue.png) | [单队列](#queue) |
| 05 | [Issue 交付时序](images/05-Issue-sequence.png) | [Issue 流水线](#pipelines) |
| 06 | [数据对象关系](images/06-Domain-model.png) | [数据模型](#data) |

<a id="context"></a>

## 概述

软件工厂在 Git 仓库中协调需求规划、开发、独立评审和交付。以 [README](../README.md) 里的订单筛选为例，怎样确认 `ORD-1` 的修复已经交付？要从需求追到通过检查的 Git 文件树，再核对最终进入基线的内容。单凭评审通过还无法回答这个问题。

**适用范围**　本篇是仓库级（L2）架构说明，依据 `software-factory@273ad02a8d37ea7845eaf02ffaa9dfda83ae487d` 的代码和配置编写（[包版本](../package.json) `0.9.0`）。实际执行端数量和部署拓扑取决于具体环境。

**图 01 · 系统边界**　绿色代表工厂，灰色代表支撑工具，白色代表人员和外部服务。实线表示任务与结果的传递，虚线表示授权或依赖关系。

![系统边界](images/01-System-boundary.png)

用户提出需求和验收条件，授权操作员确认开发就绪或作出策略要求的人工决定。工厂通过共享的 [Node.js 命令行程序](../bin/factory.mjs)分配工作、执行项目检查并保存证据。运行器负责执行岗位任务，评审意见供工厂核验。Git 管理工作树、提交和基线分支。使用 GitHub 或 GitLab 时，工厂还要核对平台上的授权事件或合并结果。项目检查可能在人工确认前就执行候选代码，因此只应在可信环境中处理可信代码。

### 工单、Issue 与调度任务

**工单**记录一次克隆中的工作及历次执行**尝试**。**Issue** 是托管平台上的需求记录。启用流水线后，调度器为 Issue 维护一条**调度任务**，通过**租约**把任务限时分配给执行端。两种交付路径都能创建 Issue，区别在于规格通过后由谁接手。

| 交付路径 | 适用场景与约束 | 完成依据 |
| --- | --- | --- |
| [单队列](#queue) | 新项目默认不配置 `pipelines`，由同一张工单连续推进。[Issue 提供商](../src/issues.mjs)默认用 `gh`，可设为 `none` 省略远端登记 | 默认集成复测通过后快进本地基线。选择 GitHub 拉取请求（PR）交付时，须确认本地基线已包含远端合并提交，且合并文件树与受测集成树一致。成功后工单为 `merged` |
| [Issue 流水线](#pipelines) | 启用 `pipelines` 时，需求工单发布 Issue 后停在 `planned`。操作员在 Issue 上标记开发就绪。开发和交付沿用同一平台，走 GitHub PR 或 GitLab 合并请求（MR） | 核验远端合并、本地基线及适用的验收证据并同步 Issue 后，调度任务达到 `done` |

[本仓库](../.factory/config.json)采用 GitHub Issue 流水线，改动经独立分支的 PR 合入 `main`。测试设计与覆盖情况见[质量与测试](quality-and-testing.md)。

<a id="components"></a>

## 总体架构

**图 02 · 模块依赖**　工单引擎推进单张工单，流水线控制模块协调多条 Issue，开发时调用工单引擎。绿色节点是工厂的业务模块，灰色节点提供共享能力。绿色实线表示控制流程，虚线表示构建、查询和存储依赖。多数模块在处理命令的 Node.js 进程内运行。

| 运行边界 | 启动入口 | 职责与状态归属 |
| --- | --- | --- |
| 项目 CLI | `factory run` | 按当前模式推进工单队列。引擎记录工单状态和事件 |
| 流水线控制模块 | `factory start` | 扫描 Issue、派发任务并发布候选。仅当启用 `delivery.autoMerge` 时运行交付循环 |
| 远端执行端 | `factory worker connect` | 主动领取任务，在自己的克隆中运行引擎并回传候选。租约由调度端维护 |
| 查询服务 | [`factory web`](../src/web.mjs) | 按需读取本地项目数据，无权派单或批准合并 |

![模块依赖](images/02-Module-dependencies.png)

### CLI 与项目配置

三个平台共用 [`factory` 命令入口](../bin/factory.mjs)。需要项目配置的运行命令从 `.factory/config.json` 读取团队、基线和策略，再按顶层字段合入 `.factory/local.json` 允许的本机设置。本机设置不能启用流水线或项目未开启的自动合并，也不能取消项目要求的 PR 交付或改变其目标分支。项目启用流水线后，本机还不能覆盖检查、交付等门禁。[流水线入口](../src/pipeline-cli.mjs)还会在启动调度前核对基线分支、已提交的项目配置和远端仓库。

### 团队构建与安装

[团队定义](../teams/standard.json)规定各岗位做什么， [流程契约](../src/contract.mjs)规定阶段、岗位权限和交接要求。 [构建器](../src/build.mjs)据此生成平台插件、技能和 `workflow.json`。CLI 安装命令在临时目录发起构建， [安装器](../src/install.mjs)预检后按 [平台适配器](../src/adapters/targets.mjs)的方案写入项目，安装包保存在 `.factory/tools/<platform>/`。运行时插件调用共享 CLI，CLI 从自身的 `teams/` 加载团队定义。安装包里的流程文件可用于核对安装时的岗位映射。

### 规格与知识

[规划模块](../src/planning.mjs)维护需求草稿和澄清结果。技术规划岗位在已有需求上追加任务，[规格校验器](../src/spec-schema.mjs)核对字段、任务与验收条件的对应关系及独立审查证据。是否进入开发还取决于项目选择的交付路径。

[知识模块](../src/knowledge.mjs)为岗位提供产品和技术资料。单队列按工单内容检索相关片段，Issue 流水线先提供入口索引，岗位可用 `factory knowledge read <index> <path>` 按需读取资料。资料仅用于核对需求与事实，不能授予写入或审批权限。

### 工单引擎

[引擎](../src/engine.mjs)为工单记录基线，分配工作树并按阶段调用岗位。实现和修复岗位交回文件改动，引擎核对实际差异、生成提交、执行项目检查并收集评审证据。单队列中，引擎还根据[合并策略](../src/merge-policy.mjs)决定是否等待人工确认并安排串行集成。Issue 开发复用同一引擎生成候选，后续发布由流水线控制模块负责。

#### 隔离与工作树

[工作树适配器](../src/adapters/workspace.mjs)默认在本次执行的 `runner` 为 `orca` 时调用 Orca，其余情况调用 Git，可用 `workspaceProvider` 单独指定。引擎保留实现工作树，每轮从候选提交另建工作树做检查和只读评审。单队列集成时再建工作树，验证候选与最新基线合在一起的结果。这些工作树隔离工作文件，同一系统账户的进程仍共享主机权限。

### 岗位执行与平台适配

[调用模块](../src/invoke.mjs)把团队指令、阶段权限和工单上下文组合成任务。规格阶段一律只读。进入代码阶段，只有实现和修复岗位可在分配的工作树内写入。通常优先使用 `runners` 中的岗位设置，其次使用 `runner`，默认用 `codex`。[进程适配器](../src/adapters/runners.mjs)为 Codex 和 DSH 生成调用参数，调用模块每次启动新进程。

<a id="orca-run"></a>

#### Orca 原生群与自动化记录

[Orca 派单模块](../src/orca.mjs)复用各岗位独立机器人的固定群会话。 [发送端](../src/adapters/orca-room-post.mjs)通过原生自动化派单， [接收端](../src/adapters/orca-room-store.mjs)按派单标记、自动化记录和群席位核对回复。工厂只接收本次派单对应成员会话的最终结果。排程异常时，见[如何核对 Orca 回执](#orca-recovery)。

<a id="operations"></a>
<a id="workers"></a>

### Issue 调度与执行端

[流水线控制模块](../src/pipelines.mjs)从[需求池](../src/backlog.mjs)读取就绪 Issue。 [调度器](../src/scheduler.mjs)维护任务与租约，按依赖和优先级为任务匹配有空余容量且能力符合要求的团队。

**图 03 · 调度端与执行端**　虚线框表示调度进程，绿色实线从调用方指向被调用方，虚线箭头表示存储访问。调度端默认在进程内执行本机任务。指定 `--roster` 后也接受[远端执行端](../src/worker.mjs)的请求，再加 `--scheduler` 则停止本机领单。远端执行端主动发起所有请求，租约随轮询响应返回。

![调度端与执行端](images/03-Scheduler-and-workers.png)

同一需求池只应运行一个调度端。引擎的 `pipeline-scheduler` 锁只保护同一项目存储目录，无法协调独立克隆。扩容时应在同一调度端下增加执行端容量。

Issue 开发和调度端复验远端候选时，均以获派团队的 `agent` 作为本次运行器，清空岗位覆盖设置。即使调度端不领取本机任务，也需要能执行项目检查和独立评审。

### 交付与验收

单队列选择 PR 交付时，引擎调用 [GitHub PR 适配器](../src/pull-request.mjs)和适用的[自动合并模块](../src/auto-merge.mjs)，不经过 Issue 流水线的交付扫描。

Issue 流水线的[交付模块](../src/delivery.mjs)通过[远端适配器](../src/adapters/delivery.mjs)核对平台授权、检查与审批，结合项目风险策略决定是否提交合并请求。

持续集成失败时，[流水线控制模块](../src/pipelines.mjs)从交付扫描结果中确认返修授权，核实 PR 属于工厂已发布的候选后，才调用[返修模块](../src/repair.mjs)，由它启动修复岗位。

启用逐项验收时，[验收模块](../src/pr-acceptance.mjs)为已关联调度任务的 PR 重建集成树，记录工程检查、逐项命令结果与人工实测。流水线控制模块核验远端合并结果、本地基线和适用的验收证据，同步 Issue 后才将对应任务标为完成。

### 存储与查询

[存储模块](../src/storage.mjs)定位项目目录，工单引擎和调度器分别维护工单记录与任务分配。[进程内查询服务](../src/factory-service.mjs)供 CLI 和 [Web 服务](../src/web.mjs)共用。[工单视图](../src/ticket-view.mjs)把本地记录关联成摘要和详情，供控制台显示。Web 服务独立启动，只提供查询。

<a id="monitoring"></a>

### 监控与遥测

[指标模块](../src/metrics.mjs)按时间窗口汇总阶段耗时、失败和已知用量。监控页同时汇总群派单数据。[遥测模块](../src/telemetry.mjs)可向外部接收端发送阶段指标、追踪和日志，默认关闭。监控数据用于排障和比较运行情况，不参与合并决策。

<a id="flows"></a>

## 关键流程

以订单筛选缺陷为例，两条路径都先起草规格、澄清需求。README 示例采用单队列，引擎在原工单上推进到集成。启用 `pipelines` 时，需求线将通过校验的规格发布为 Issue，完成交接。开发还要等授权操作员将 Issue 标为就绪。

<a id="queue"></a>

### 单队列

单队列用 `state` 表示工单所处的状态，用 `stage` 记录最近一次阶段事件。例如 `ORD-1` 的状态为 `running` 时，阶段可能是实现 `build`、候选检查 `check` 或集成复测 `integration-check`。要判断还有谁在等待它，需看其他工单的 `dependsOn`。只有列出的前置工单全部达到 `merged`，[引擎](../src/engine.mjs)才会调度后续工单。

**图 04 · 单队列状态转换**　上方的 `running` 表示开发，下方的 `running` 表示串行集成。两处使用同一状态值，要结合阶段区分。图中只展开审批、集成复测和交付分支。

![单队列状态转换](images/04-Single-queue.png)

#### 从规格到合并队列

| 处理环节 | 继续条件 | 条件未满足时 |
| --- | --- | --- |
| 规格与澄清 | [规划模块](../src/planning.mjs)保存初稿，澄清后追加技术任务。引擎验证规格结构和独立审查证据，再按配置登记 Issue | 若需确认订单按哪个时区划分日期，工单停在 `needs-clarification`。本轮问题答完后回到 `queued`，下次沿用初稿与答案重新扫描。规格结构有误时，`spec-fix` 最多修订 `maxSpecRepairs` 次（默认 2 次）。用尽次数仍未通过，或独立审查证据无效，工单转为 `held` |
| 候选与返修 | 候选通过项目检查和适用的逐项验收命令后，交独立评审。单队列保存评审意见作为证据，评审者的结论不决定放行 | 检查未通过时，修复岗位根据失败记录改动代码，引擎对新提交重新检查。用尽修复次数仍未通过则为 `held` |
| 合并策略 | 无须人工确认或已获批准的候选进入 `merge-queued` | 需要确认时停在 `needs-human`，等待期间不占执行名额。授权操作员拒绝后为 `rejected` |

[合并策略](../src/merge-policy.mjs)默认按风险判断，命中人工复核路径或超过变更行数上限时需要确认。手动模式要求逐单确认。即使在自动模式下，行数未知或显式指定 `--require-human` 也要人工确认。示例中的 `ORD-1` 指定了后者。批准只适用于本次尝试的完整候选提交。引擎在批准和集成时核对规格、候选、策略配置和检查及评审记录的摘要，防止分支移动后沿用旧证据。

#### 串行集成与交付

无依赖冲突的工单可在 `concurrency` 限额内并行开发。假设另一张工单先合入了日期转换函数，原先通过的订单筛选测试就没有覆盖这次组合。引擎按进入合并队列的时间串行集成，把候选合到最新基线的独立工作树里，重新评估风险并运行检查。发生合并冲突、出现新的人工复核理由或复测不通过时，工单转为 `held`，基线保持不变。

本地交付将基线快进到受测的集成提交。选择 [GitHub PR](../src/pull-request.mjs) 时，引擎分别固定候选和集成提交，工单进入 `pr-ready`。打开 PR 时若本地基线已向前推进，工单重新排队集成。成功建单或复用 PR 后进入 `pr-open`。

假设项目配置了 PR 交付。示例中的 `ORD-1` 带有 `--require-human`，获批后才可排队集成。集成通过后，操作员运行 `factory pr open ORD-1` 创建或复用 PR。即使开启 `delivery.autoMerge`，工厂也不会自动合并该 PR。其他符合自动合并条件的 PR 即使已在 GitHub 上合并，工单仍为 `pr-open`。同步时须确认远端合并提交已包含在本地基线内，且文件树与受测集成树一致，才记为 `merged`。[关闭但未合并的 PR](../test/merge-engine.test.mjs) 在同步后使工单转为 `rejected`，依赖它的工单继续等待。

<a id="pipelines"></a>

### Issue 流水线

<a id="setup"></a>

#### 三条线如何交接

在[本仓库的配置](../.factory/config.json)下，假设需求线把 `ORD-1` 发布为 GitHub Issue。原需求工单停在 `planned`。开发线以 Issue 为依据分配任务，另建开发工单。交付线追踪 PR，合并后更新调度任务。**查需求看 Issue，查谁在做看调度任务，查哪版代码已合入看 PR 和基线。**

![Issue 交付时序](images/05-Issue-sequence.png)

**图 05 · Issue 交付时序**　以远端执行、人工逐项验收和工厂发起合并为例。实线表示调用，虚线箭头表示返回。执行端收到候选回执，只能证明调度端已接收结果。远端候选复验失败时，流程在隔离任务后终止。即使远端合并成功，调度端仍要核对基线和验收证据才能结单。

顶层 `delivery.autoMerge` 控制自动交付扫描，本仓库设为 `true`。关闭时，开发线仍可推送分支、创建 PR 并写标签。开启后扫描可以实际提交合并请求，也会核对已关联 PR 的人工合并结果。

<a id="ready"></a>

#### 从人工就绪到开发租约

[需求池](../src/backlog.mjs)也接受手工创建的 Issue，须有明确的标题、目标、范围和验收标准。无论来源，列入 `pipelines.operators` 的操作员都要在定稿后添加 `factory:ready`。工厂核对标签事件和内容编辑时间。标题、正文和分派标签决定修订 `revision`，本次加标签的事件编号决定授权代次 `generation`。更改需求或分派条件后须重新标记就绪，旧授权不能覆盖新范围。

开发工单的 `kind` 固定为 `software`，不会通过 Issue 继承原工单的交付类型、`--require-human` 或 `dependsOn`。开发授权来自 Issue 的就绪标记，合并另受交付策略约束。需求池从 Issue 正文或分派标签读取依赖，[调度器](../src/scheduler.mjs)按同仓库 Issue 编号匹配前置任务。前置任务全为 `done` 后，调度器再按优先级、排队顺序和团队能力、容量匹配执行端。每次领取产生分配序号 `fence` 和租约令牌。执行端凭令牌续约和回传结果，租约过期的任务进入 `quarantined`。后续关联 PR、更新候选和结单还要核对分配序号，避免旧结果覆盖新分配。

#### 从候选到发布

执行端沿用 Issue 范围，拆分技术任务，再实现、检查和评审。开发工单到达 `candidate` 后，由执行端回传单提交补丁和证据摘要。[流水线控制模块](../src/pipelines.mjs)核对授权、分配和基线，按[补丁重建候选](../src/candidate.mjs)，核对提交、文件树和受保护路径。对于远端执行端提交的候选，流水线控制模块还会在调度端调用引擎，重新执行检查和独立评审。复验失败时，调度任务转为 `quarantined`。

流水线控制模块创建或复用 PR，交由调度器登记回执。[平台适配器](../src/adapters/backlog.mjs)确认当前账号是获授权的 PR 作者，核对仓库、源分支、目标分支、候选提交及非草稿状态。若从未标过 `factory:merge`，工厂可自动添加。已有有效授权可以复用，已撤销或来源不明时停止。随后工厂将 Issue 标为 `factory:in-review`。

<a id="deliver"></a>

#### 交付门禁与返修

[交付扫描](../src/delivery.mjs)也处理带有效合并授权的人工 PR。[平台检查](../src/adapters/delivery.mjs)涵盖 PR 声明的远端合并依赖、分支保护、持续集成（CI）和原生审批。工厂另查受保护路径和变更风险。本仓库对常规低风险改动还调用决策服务，达到阈值或服务不可用时要求人工复核。建议不能解除已有门禁。

本仓库启用 `ownerSelfReview`。要在 GitHub 上使用这项自审规则，PR 作者须为获授权的操作员，且是个人仓库所有者或所属组织的在任管理员。只有该作者最近一次评审针对当前 PR 提交，状态为 `COMMENTED`，正文恰为 `factory:owner-approve <head>`（其中 `<head>` 为完整提交哈希），工厂才将这次自审计为风险复核确认。它不计入 GitHub 要求的原生审批数。

CI 失败时的[自动返修](../src/repair.mjs)和操作员根据 GitHub 评审反馈发起的返修，都要求 PR 已由工厂发布并登记，且 `factory:merge` 和 `factory:repair` 授权均有效。评审反馈返修还须启用 `reviewEvidence`。合并冲突不会触发自动改码。返修后重新检查、独立评审并核对授权和远端版本，再推送新提交。

<a id="acceptance"></a>

#### 逐项验收与依赖解除

本仓库启用 `pipelines.delivery.reviewEvidence`。开发阶段若[结构化评审](../src/review-gate.mjs)缺项、格式不符、报告未实现或发现中高严重度问题，引擎会在剩余修复次数内安排返修。工厂提交合并请求前，还需对已登记的工厂 PR [逐项验证集成树](../src/pr-acceptance.mjs)。例如，工程检查通过后，仍要验证结束当天的订单是否齐全。项目可按 Issue 和修订在 `acceptanceChecks` 中指定逐项命令。本仓库共享配置未指定，须由授权操作员实测并在本机交互终端确认。若平台要求合并队列或列车，固定基线的验收无法覆盖未来组合，须人工处理队列并核验实际合并树。

远端合并后，工厂还要核对本地基线和实际合并树。调度端本地基线尚未包含合并提交时，交付扫描结果的 `sync` 字段为 `awaiting-base`。基线已包含合并提交，但验收证据无法覆盖实际合并树时，该字段为 `awaiting-acceptance`。两种情况下调度任务都仍为 `candidate`。两项通过并同步 Issue 后，[调度任务才进入 `done`](../test/pipelines.test.mjs)，依赖它的任务才可领取。

<a id="data"></a>

## 数据模型

### 项目标识与存储位置

同一仓库的两个独立克隆可以各有一张 `ORD-1`。[存储模块](../src/storage.mjs)为新登记的 Git 项目分配 UUID，在 Git 公共目录的 `factory-storage.json` 保存项目标识和存储根目录。同一克隆的关联工作树共享此指针，独立克隆各自登记。默认项目目录为 `~/.factory/projects/<UUID>/`。

运行 `factory storage status` 查看存储位置。已登记项目的 `dir` 是实际目录，尚未登记且没有旧队列时为 `null`。旧文件后端在 `.factory/state/` 保存队列。若返回关联工作树的旧队列清单，各目录见 `sources[].dir`。只有使用旧文件后端的项目才需要在启用 Issue 调度前[核验并迁移](../src/storage-admin.mjs)到 SQLite。

### 工单、事件与调度任务

**图 06 · 数据对象关系**　实线表示按标注字段关联。例如，一张工单可以有零到多条事件，每条事件只属于一张工单。虚线箭头表示从已核验的候选结果追溯开发工单，该工单可能位于另一份克隆中。

![数据对象关系](images/06-Domain-model.png)

[工单库](../src/adapters/sqlite.mjs) `state.db` 保存工单现状与历史事件，[调度库](../src/scheduler.mjs) `control.db` 保存 Issue 的分配和候选回执。下表区分数据库列与 JSON 记录内的字段。SQLite 通过外键约束事件与工单的关系，并用触发器限制 `events` 和 `pr_history` 只能追加记录。调度记录之间以及跨库、跨文件、跨主机的关联由应用代码核对。

| 实体 | 标识与存放位置 | 关联关系 |
| --- | --- | --- |
| 工单 | 主键为 `tickets.id`，`record` 中的 JSON 保存当前状态。`attempt` 首次入队时为 0，每次开始新尝试时递增。首次入队和重试入队时均无 `stage` | 一张工单可有多次执行尝试。工单 ID 与 `attempt` 共同标识一次尝试，没有独立的尝试表 |
| 阶段事件 | 主键为 `events.seq`，外键 `events.ticket_id` 引用 `tickets.id` | 按 `attempt` 列区分同一工单的多次尝试。事件 JSON 可含轮次 `round`，规划轮次与代码检查轮次分别计数 |
| Issue 与调度任务 | 主键 `jobs.key` 由平台、仓库和 Issue 编号组成。`issue` 中的 JSON 保存快照，包括修订 `revision` 和授权代次 `generation` | 每个键保留一条当前任务。授权表用联合主键 `grants(key, generation)` 记录已见的授权代次，防止重复使用旧授权 |
| 执行端与租约 | 领取时在任务行写入 `workerId`、`team`、`fence`、`token` 和 `expiresAt` | 执行端标识对应 `workers.id`。`assignments` 表按执行端和团队登记最近一次分配序号，当前租约保存在任务行 |
| 候选与 PR | 任务的 `result` JSON 中，`id` 和 `head` 指向开发工单及原始提交，`pr.head` 表示当前 PR 提交 | 关联 PR 或登记返修提交时向 `pr_history` 追加记录。主键为 `(number, prefix, head)`，其中 `prefix` 标识平台及仓库。每行还保留 Issue 键和分配序号 |

以 Issue 流水线为例，需求工单 `ORD-1` 可以停在 `planned`，开发工单停在 `candidate`，而调度任务的 `jobs.state` 已是 `done`。开发工单的 `external.key` 对应 `jobs.key`，已核验候选的 `result.id` 对应执行端的开发工单 ID。

### 如何定位同一需求的不同候选

同一条 Issue 可能被分配多次。Issue 键定位任务，授权代次标识哪次就绪事件生效，修订标识获准处理的内容，分配序号区分历次领取。[流水线控制模块](../src/pipelines.mjs)用 Issue 编号以及 `key`、`generation`、`revision`、`fence` 四项的组合摘要生成开发工单 ID。因此，同一条 Issue 重新分配后可以对应不同的开发工单。

追溯返修时，先用 Issue 键和分配序号把 PR 历史关联到本次任务，再核对 PR 提交。只按 Issue 键查找，可能读到上一次分配的 PR。若授权在租约生效期间或候选待处理时发生变化，[调度器](../src/scheduler.mjs)会隔离任务并推进分配序号。[调度测试](../test/scheduler.test.mjs)覆盖了旧租约失效的情形。

### 受测提交与验收证据

单队列的候选检查和集成复测文件通过 `criteria` 字段保存逐项命令结果。Issue 流水线中已登记工厂 PR 的[独立验收记录](../src/acceptance.mjs)存放在 `acceptance/` 下。记录标识绑定 Issue 内容、修订、授权代次、分配序号、PR、来源分支、候选提交、集成基线和检查策略。记录中的文件树用于比对实际合并结果。

沿用[单队列示例](#queue)。假设 `ORD-1` 首次执行时检查失败，修复一次后通过检查并完成独立评审。在项目目录的 `runs/ORD-1/1/` 下，对比 `0-check.json` 和 `1-check.json` 的提交与进程结果。`policy.json` 关联候选检查与评审摘要，人工决定另存 `human.json`。只有操作员批准、工单进入集成并完成复测后，才会生成本例的 `1-integration-check.json`。

走 Issue 流水线时，沿需求工单查 Issue，再从调度任务查开发工单和 PR。开发尝试的文件在执行端，远端候选的复验记录在调度端。若 PR 已返修，最初回传的提交可能早于当前 PR 提交，应按后者核对验收记录中每项命令的结果或人工确认。

### 看板的派生视图

[工单视图](../src/ticket-view.mjs)可按同一项目内的 Issue 关联多张工单，把被接替的记录归入历史。匹配当前开发工单的调度任务已有 PR 且为 `done` 时，视图可标注已交付。SQLite 项目还可从 `board-history.json` 读取与状态、尝试和更新时间相符的本地标注。**历史分类不改写工单状态。** 当前实现没有统一的工单终态归档机制，历史中也可能有待补验收的记录。

<a id="interfaces"></a>

## 接口设计

| 调用方 | 接口边界 | 成功返回能确认什么 |
| --- | --- | --- |
| 操作员 | CLI 进程 | 命令已返回结果。交付进度要看工单或调度任务的状态 |
| 浏览器 | 本机只读 HTTP 服务 | 项目查询返回查询时的本地记录快照。`/api/telemetry` 返回共享 Prometheus 后端的跨项目汇总值，服务端默认缓存 30 秒 |
| 远端执行端 | 调度端 HTTP 服务 | 调度端接受了本次租约操作。发布和合并另有检查 |
| 工单引擎 | 岗位调用 | 已取得可供校验的回复，工单由引擎推进 |

### 操作员与项目 CLI

[CLI](../bin/factory.mjs) 通过命令行参数接收操作意图，按需从项目配置读取基线和检查策略。例如 `factory add` 接收工单 ID、标题和正文，将工单入队并输出工单 JSON。`factory status` 返回本地工单数组，省略 `planning` 字段。要看待答问题，可用 `factory spec show ORD-1` 按工单 ID 查询。参数和选项以 `factory help` 为准。

`issues.provider` 默认为 `gh`，只有单队列可设为 `none`。`delivery.mode` 默认为 `local`，单队列也可选 GitHub 的 `pull-request` 模式。Issue 流水线要求 `delivery.mode` 为 `pull-request`，`issues.provider` 和 `pipelines.provider` 的生效值同为 `gh` 或同为 `glab`，`pipelines.readiness` 为 `manual`。`origin` 的拉取和推送地址都须指向 `pipelines.repository` 指定的仓库。

单队列中，`factory run` 处理符合条件的工单，可推进到本地集成并更新基线。启用流水线时，`factory planning run` 复用 `run`，需求工单发布 Issue 后停在 `planned`，开发交给调度端安排。项目的 `check` 是命令及参数数组，例如 `["npm", "test"]`。

正常运行结束时，CLI 根据本地全部工单的当前快照输出摘要数组并确定退出码，包括本次未执行的工单。若快照中有 `held`、`failed`、`needs-human` 或 `needs-clarification`，退出码为 1。仅有 `rejected` 不会触发该退出码。CLI 将用法异常 `UsageError` 映射为退出码 2，其他未处理异常映射为 1，诊断写到标准错误。

### 引擎与岗位、工作树

[岗位调用](../src/invoke.mjs)和[工作树分配](../src/adapters/workspace.mjs)是工厂内部接口。引擎向岗位传递工单、岗位、轮次、工作目录和阶段所需的证据。进程型运行器从标准输入读取提示，Codex 和 DSH 的原生事件经[结果解析器](../src/adapters/usage.mjs)提取最终文本和可用的用量。Orca 从对应群会话取回文本。空回复、进程超时或异常退出都会使调用失败。

规格阶段一律使用 `read-only`，包括由 `repair` 执行的 `spec-fix`。代码阶段只有 `build` 和 `repair` 获得 `workspace-write`，其他岗位仍为只读。

引擎向 `acquire` 提供用途、目标提交、工单 ID、尝试号和输出目录，得到含绝对路径 `cwd` 和分支 `branch` 的句柄。引擎核对仓库、提交、工作树身份和清洁状态后才交给岗位。释放时将句柄交回 `release`。若未合入的候选由专用 PR 引用保留，还要验证该引用指向的提交。

### 浏览器与本机只读服务

[`factory web`](../src/web.mjs) 默认在 `127.0.0.1:4317` 汇总本机已登记项目。下列 GET 接口成功时返回 JSON，出错时返回纯文本。汇总模式用 `project` 指定服务返回的项目短标识。使用 `--current` 时省略该参数。

| 路径 | 参数与结果 |
| --- | --- |
| `/api/console`、`/api/board` | 前者返回工单摘要与统计，后者还含详细事件、指标与群派单记录 |
| `/api/ticket` | `id` 指定单张工单，汇总模式还必须指定项目 |
| `/api/monitor` | `hours` 可取 24、48、168 或 720，默认 48。返回汇总统计，省略工单列表 |
| `/api/dispatches` | `page` 从 1 开始，每页最多 20 条群派单记录 |
| `/api/telemetry` | 成功时返回 `samples`。未启用 Prometheus 查询或请求带参数时返回 404，启用后查询失败返回 503 |

主机或来源检查不通过返回 403，非 GET 请求返回 405。找不到路径、项目或工单，或 `hours` 取值不受支持时返回 404。查询发生异常时返回 503。Web 只提供筛选后的视图，不能下载原始执行证据。

### 远端执行端与调度端

[`factory start`](../src/pipeline-cli.mjs) 提供 `--roster` 时开放[执行端接口](../src/worker.mjs)，默认监听 `127.0.0.1:4319`。同时指定 `--scheduler` 可关闭本机领取。回环地址外必须用 HTTPS。执行端发送 POST 请求，以 `x-factory-worker` 标识身份，用 `Authorization: Bearer <token>` 提交名册对应的身份令牌。JSON 请求体中的 `token` 是本次分配的租约令牌。

| 路径 | 请求体 | 成功结果与副作用 |
| --- | --- | --- |
| `/claim` | `{}` | 长轮询领取任务，返回含 Issue、团队和令牌的租约，无匹配时返回 `null` |
| `/heartbeat` | `token` | 续约并返回新的 `expiresAt` |
| `/complete` | `token`、`result` | 仅登记候选并返回任务的 `key` 和 `state`，发布前还须由调度端复验。候选 JSON 必须小于 1 MiB，不能自带 PR 回执 |
| `/quarantine` | `token` | 隔离结果不明的任务并返回 `null` |

身份校验失败返回 401，认证后方法或路径不匹配返回 404。需要租约时未提供字符串令牌，或候选结果包含本次身份令牌或租约令牌时，返回 400。请求体解析失败、其他候选校验异常或租约失效时返回 409。

#### 租约时限与候选交接

默认情况下，没有任务时一次长轮询最多等待 20 秒。[调度器](../src/scheduler.mjs)发放的租约默认有效 120 秒。远端执行端在执行期间通常每 15 秒发送一次心跳。调度器在下一次事务开始时检查过期时间，隔离租约已过期的任务。心跳失败时，执行端请求中止本次工作。

从提交结果到发布候选，需要经过两次不同的核验。

1. **登记结果。** 调度端检查执行端身份、有效租约和结果的结构与大小。`/complete` 成功后消耗租约令牌，将任务状态写为 `candidate`。用相同令牌重发会失败。若响应丢失，先按[恢复规则](#recovery)核对任务。
2. **发布前复验。** [流水线控制模块](../src/pipelines.mjs)核对 `id` 与分配记录是否相符，并检查 `check`、`review` 两个摘要的格式。首次关联 PR 前，[候选适配器](../src/candidate.mjs)解码 Base64 格式的 `commit` 和 `patch`，基于 `base` 重建提交并核对 `head` 和 `tree`。对远端候选，控制模块还会重新执行检查和独立评审。

### 代码托管平台与观测出口

[GitHub](../src/pull-request.mjs) 和 [GitLab](../src/adapters/gitlab-pr.mjs) 适配器接收候选提交和基线信息，推送分支并创建或复用请求，统一返回 `number` 和 `url`。[交付适配器](../src/adapters/delivery.mjs)通过 `gh` 或 `glab` 查询平台，核验身份、授权和检查结果。证据不完整时阻止合并，远端写入结果不明时按[恢复规则](#recovery)核对。

设置 `OTEL_EXPORTER_OTLP_ENDPOINT` 可通过 [OTLP/HTTP](../src/telemetry.mjs) 导出遥测，`OTEL_SDK_DISABLED=true` 会关闭导出。为 Web 服务设置 `FACTORY_PROMETHEUS_URL` 可启用[固定查询](../src/prometheus.mjs)，汇总同一后端最近 48 小时的阶段执行量，无法按项目拆分。后端需将增量转为累计值。两个端点都要求有效的 URL，不得包含凭据、查询参数或片段。回环地址以外必须使用 HTTPS。

<a id="risks"></a>

## 风险与措施

### 执行环境与输入可信度

| 风险 | 现有措施 | 剩余限制与处置 |
| --- | --- | --- |
| 人工确认前执行候选代码 | [引擎](../src/engine.mjs)在独立工作树检查候选，限制传入项目检查的环境变量 | 工作树隔离不限制主机权限。执行端和调度端复验都应使用可信代码和主机。自定义 `command` 运行器须自行落实沙箱权限 |
| 资料缺失或外部内容夹带指令 | [知识模块](../src/knowledge.mjs)检查路径并报告缺口，[调用模块](../src/invoke.mjs)将资料和上游输出标为不可信输入 | 本仓库配置为 `"knowledge": []`，`factory context` 会报告缺口。若项目声明的必需入口无法读取，`factory run` 在领取工单前停止。Issue 开发岗位构造任务时遇到同一问题，该次调用也会失败 |
| 工作树被复用或意外改写 | 引擎[拒绝复用实现工作树做检查](../test/workspace-engine.test.mjs)，释放前核对身份与清洁状态 | 若工作树身份改变或存在未提交改动，工厂保留现场。清理前按 `workspaces.jsonl` 核对提交、路径和释放记录 |
| 多台主机重复分配任务 | 执行端核对获派团队、运行器和基线提交，[调度器](../src/scheduler.mjs)核对租约归属 | 独立克隆之间没有共享的调度锁。同一需求池只运行一个调度端，切换主机前先停旧实例并保留调度库和证据文件 |

### 路径保护与例外

[引擎](../src/engine.mjs)只允许普通候选新增或修改常规文件，拒绝删除、类型变化、符号链接和子模块。内置的 `.factory`、`.gitmodules` 及项目的 `protectedPaths` 都禁止普通候选改动。`merge.humanPaths` 用于风险判断，命中时按风险策略要求人工确认。人工确认不能解除路径保护。

单队列先按交付类型做[静态检查](../src/productivity.mjs)。`skill` 检查技能文件，`mcp` 检查服务实现和测试，`readme` 检查说明文件。默认的 `software` 跳过这一步。随后引擎执行适用的文档配对和治理检查。任一检查失败，本轮即记为失败并跳过项目检查命令。

GitHub 上的[维护者提案](../src/adapters/maintenance.mjs)是受保护文件的有限例外。`maintenanceProposal` 绑定指定工厂 PR、Issue、原始提交和逐一列出的授权文件。返修须从已核验的检查点恢复。交付时，工厂要从[返修记录](../src/repair.mjs)核实新提交和授权，并按[自审规则](#deliver)核对指定所有者对当前提交的确认。GitHub 要求的原生审批仍须满足。

### 配置与版本兼容性

| 风险 | 现有代码约束 | 维护建议 |
| --- | --- | --- |
| 岗位在非预期平台执行 | [调用模块](../src/invoke.mjs)通常优先采用岗位覆盖配置。Issue 开发和远端复验时，[控制模块](../src/pipelines.mjs)清空岗位覆盖，改用获派团队的运行器 | 分别核对团队绑定和工作树提供商。单独改变某一岗位的运行器不会切换工作树提供商 |
| 安装插件覆盖本地改动 | [安装器](../src/install.mjs)比对受管文件的记录摘要，发现本地修改时拒绝覆盖。绑定 Orca 原生团队实例时，不能再同时指定 `orcaBots` 和 `orcaTeam` | 将本地定制与生成文件分开保存。更新前核对将要生效的团队和机器人绑定 |
| 调度端与执行端协议版本不一致 | [执行端协议](../src/worker.mjs)校验身份、租约与载荷，没有版本协商。领单成功仍可能在回传或复验补丁时失败 | 建议两端同步升级。混用版本前，在隔离环境验证一次领取、续约、回传和复验全过程 |
| 新旧队列各自写入 | 注册完成后，[存储模块](../src/storage.mjs)拒绝通过旧文件后端句柄写入。[工单库](../src/adapters/sqlite.mjs)要求已有数据库的结构版本为 1。 [调度器](../src/scheduler.mjs)在事务中将调度库从版本 1 升到 2 | 迁移前备份队列并核对关联工作树，切换后比对工单数和事件历史。回退 CLI 前需单独验证旧版本能否读取升级后的调度库 |

<a id="recovery"></a>

### 事务边界与故障恢复

工厂用进程锁防止多个协调进程同时推进同一队列。SQLite 在同一事务中保存工单及随附的数据库事件，调度器用独立事务处理领取、续约和回传。两库、证据文件、Git 和远端平台之间没有共同事务。中断后，单条日志只能说明执行到了某一步。

- **本地快进后中断。** 单队列[引擎](../src/engine.mjs)重启时只核对没有 `external` 标记且状态仍为 `running` 的工单，检查准入证据、集成复测、父提交和基线历史。能证明快进已完成才补记 `merged`，否则记为 `failed`。普通工单在 `failed` 或 `held` 时可重试，下次执行另计一次尝试。
- **远端合并回执不明。** Issue 流水线的[交付模块](../src/delivery.mjs)在提交请求前记录意图。超时可能发生在平台已经受理之后，后续扫描先核对远端合并结果或队列条目。结果不明时保留记录，避免重复提交。
- **开发租约失效。** 人工恢复前先停调度器，核对执行端工作树和远端 PR。只有 `quarantined` 或 `candidate` 任务可按当前 `fence` 重试或取消。重试还要求记录中的授权有效且未关联 PR。取消调度任务不会撤销已发生的远端写入。

### 调度停机与 Orca 回执异常

调度端停机会中断派单和续约。心跳失败时，[远端执行端](../src/worker.mjs)请求中止正在执行的工作。若丢失的是回传结果的响应，调度端可能已经接收候选。网络恢复后先核对租约和候选记录，再判断是否需要恢复任务。

<a id="orca-recovery"></a>

[Orca 派单模块](../src/orca.mjs)在回执标识冲突或席位改变时停止等待。排程异常时，先查原生自动化记录和群消息，再按派单标记核对工厂回执。一般工单的 `room.jsonl` 位于本次尝试目录，调度端复验远端候选时则写入状态目录下的 `remote-checks/<id>/<UUID>/`。[PR 返修](../src/repair.mjs)未传入 `recordDispatch`，不会生成这份回执文件。再次派单前需确认旧排程已停止。

### 限制与待核实事项

代码基线能说明工厂具备哪些检查能力。复核一次运行时，先核对实际使用的 CLI 版本和生效配置。若部署了调度端和执行端，还要分别核对两端的版本。核实交付时，查验工单证据和本地基线。本地交付要确认基线已包含受测集成提交。远端交付要确认基线已包含远端合并提交，并核对平台记录和适用的验收记录。本仓库未配置[知识源](../.factory/config.json)，也未关联上级 L1 架构文档。跨仓库的部署职责不在本篇范围内。

回到 `ORD-1`。在看板的当前和历史列表中按项目查到工单后，单队列看工单是否为 `merged`。Issue 流水线沿 Issue 编号用 `factory pipeline status` 核对调度任务。即使 PR 已合并，任务仍为 `candidate` 时也要查基线、验收和 Issue 同步进度。任务达到 `done` 才说明这次交付已完成。

各项措施对应的检查与测试依据见[质量与测试](quality-and-testing.md)。
