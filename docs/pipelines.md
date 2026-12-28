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

本仓库在共享配置 `.factory/config.json` 的 `merge.humanPaths` 中列出了 CLI 入口和部分需求、开发源码。工厂可以为这些改动创建 PR。交付时需要独立审查人批准当前提交，作者、交付账号及旧提交上的批准均不计入。适配器目录、调度器、合并策略和审批模块仍受保护。本仓库把单次岗位执行上限设为 90 分钟，其他项目的默认值不变。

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

示例指定了上面配置的团队及能力。优先级从 `P0` 到 `P3`，默认 `P2`。有依赖时填写同一仓库的编号，如 `#12, #19`。需求线发布的 Issue 只含产品规格：按用户故事、场景和功能组织，验收条件紧邻所属场景。人工创建或旧格式的 Issue 同样可以领取；旧的任务列表只作为 Technical Planner 的参考，不作为计划。缺少目标、范围或验收时会被阻断并逐项列出缺失项。

**再由授权人标记就绪。** 只有 `operators` 中的人员可以在定稿后添加 `factory:ready`。标题、正文或分派条件有变时，移除标签，重新核对后再添加。仅看标签是否存在，无法确认这次授权仍然有效。Issue 正文变化后旧就绪授权失效，需要重新标记。

**开发线先产出独立的 Technical Plan。** 就绪的可编码 Issue 领取后，Technical Planner 依据产品规格（版本、摘要、功能与验收标识、Issue 的 revision）生成技术计划：每个任务写明目标、依赖、本地验收和可执行的验证路径，并关联功能与验收标识或写明技术支撑理由，允许多对多追溯。开发前机器门禁校验引用是否存在、每条需求验收是否被覆盖、验证路径是否可验证、依赖是否成环，只依据结构判断，不使用模型意见或分数。门禁失败时带错误修订计划后重跑，不退回需求侧。计划存入工厂状态并随候选交付记录，不回写 Issue 正文，因此不会触发就绪失效。

**research 类型不进入开发。** `research` Issue 带专用类型标识和标签，即使标记就绪也不会被开发线领取，不产出 Technical Plan、不进入自动编码、评审或合并。人工复核证据后记录结论（可以是否定结论）并关闭，可以另起关联的开发需求。

| 运行方式 | 做什么 | 如何确认 |
|---|---|---|
| 先看分配条件 | 没有常驻调度器时运行 `factory scan` 刷新本地记录 | 用 `factory pipeline status` 查看快照，未获授权时看阻断原因 |
| 执行一批 | `factory development run` 扫描并执行一批，可写入远端 | 查分配的团队、提交和请求编号 |
| 持续开发 | `factory start` 持续扫描和调度 | 另开终端查看状态。需求线独立运行 |

<a id="deliver"></a>

## 合并后为什么依赖还在等

启用交付写入前先评估分支保护，再将顶层 `delivery.autoMerge` 设为 `true` 并提交。随后常驻进程会轮询交付。**`factory delivery scan` 会实际推进一次交付**，可能写入远端。

1. **授权与检查。** 包括人工创建的请求在内，授权人都要添加 `factory:merge`。工厂核对候选提交、基线、保护规则、持续集成（CI）结果和平台审批。优先使用平台合并队列，缺少队列时按平台能力串行处理。
2. **风险复核。** `pipelines.delivery.escalation` 可选 `none`、`decision` 或 `agent`。决策服务复用 `approval`，达到阈值时转人工。超时或无效响应也转人工。相同候选、基线和策略可复用结论。建议只能增加复核要求，无法放宽原有规则。
3. **失败修复。** 只有已登记的工厂分支在 CI 失败且同时获得合并和 `factory:repair` 授权时才自动修复。推送前重做检查和评审，核对远端版本。人工请求、冲突、授权变化或额度耗尽都会停止自动修复。
4. **同步基线。** 出现 `awaiting-base` 时，先在调度端的基线分支执行 `git pull --ff-only`，再等下一次交付扫描。只有确认合并提交已在基线中并完成 Issue 同步，关联任务才会变为 `done`，依赖它的任务才能被领取。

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

当 Issue 同时标有 `factory:ready` 和 `factory:blocked` 时，先核对本次执行。看板的工单详情能标出受保护路径拦截和实现阶段超时，隐藏具体路径和原始错误。在执行端用 `factory status` 核对本次工单，再检查保留的工作树。若任务必须改动 `protectedPaths` 中的文件，请交由维护者处理。若执行超时，先确认原进程已退出。

需要人工恢复时先停止调度器。只有 `quarantined` 或 `candidate` 任务可以按当前分配执行 `factory pipeline retry <key> <fence>` 或 `factory pipeline cancel <key> <fence>`。重试要求授权仍有效且未关联 PR。远端写入结果不明时先核实，避免重复提交。

<a id="workers"></a>

## 多机与恢复

同一项目只运行一个调度端。所有机器连接该实例，禁止各自启动独立调度器抢同一需求池。`control.db` 保存领取、心跳、代次和候选。在 `factory storage status` 指向的持久目录备份，切换主机前停旧实例。没有跨调度器的分布式锁。

调度端使用 `factory start --scheduler --roster /private/workers.json`。名册为对象数组，每项包含 `id`、`token` 和 `teams`，团队结构同项目配置，令牌应为独立生成的长随机值。客户端默认回环示例为 `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`。名册、令牌和私钥使用库外绝对路径及 `0600` 权限。跨机指定 `--host`、`--cert` 和 `--key` 并通过 HTTPS 连接。

仅接入可信机器与代码。原生工作树无法隔离系统权限。调度端从单提交补丁重建候选，传输包应小于 1 MiB。发布前调度端还要在独立工作树中重新检查和评审，因此也需要安装对应的运行器。

## 观测与验收

使用 `factory context` 读取索引，`factory knowledge read 1 path/to/detail.md` 按需读取第一个知识源中的内容。设置 `OTEL_EXPORTER_OTLP_ENDPOINT` 指向 OTLP/HTTP 接收端。`factory web` 可用 `FACTORY_PROMETHEUS_URL` 查询最近 48 小时的阶段执行总量。后端需将增量转为累计值。同一后端的多个项目会汇总，未知用量留空。

验收时分别测试正常接收和接收端不可达的情况。遥测可用于比较耗时和样本覆盖，不能决定是否合并。分析方法见[复盘与演进](evolution.md)。
