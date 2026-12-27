# 三条生产线与交付边界

<a href="pipelines.md">简体中文</a> · <a href="pipelines.en.md">English</a>

需求、开发、交付独立推进。可观测性子系统贯穿三条生产线。运行入口见 [运行手册](operations.md#构建与安装)，模块现状见[架构说明](architecture.md#流程核心)，规格流程见[规格工单操作参考](specification.md)。

## 三条生产线与外部交接池

| 生产线 | 职责 | 外部交接池 |
|---|---|---|
| 需求 | 产品和技术 Planner 把用户问题转化为可验证的规格 | 通过 `gh` 或 `glab` 发布 Issue |
| 开发 | 一个授权 Issue 交给一个团队实现与独立审查 | 默认提交一个 PR 或 MR |
| 交付 | 核验风险、审批、CI 和最新基线，确认远端结果 | PR 或 MR 对应一个目标分支 |

工厂**无内置需求管理**：人工也可以在 `gh`/`glab` 创建 Issue。只有授权人可以标记 `factory:ready`，Issue 版本变化后该标记失效；优先级按 P0–P3 管理，依赖必须已完成或已合入。一个 Issue 对应一个任务；Technical Planner 可自由拆分 subtasks；默认统一以 PR 交付。系统交接只通过 Issue 与 PR 两个外部池发生。

## 需求拆解与知识

- 产品与技术 Planner 分工：一次起草，每轮最多 5 项澄清，全部答完继续扫描直至无新增问题；澄清后独立 `tech` 阶段只生成 tasks 与验收映射。
- 结构问题交独立 `spec-fix` 修订，Inspector `spec-check` 逐条给出原文摘录证据；机器门禁通过后才创建 Issue。门禁检查、建单与失败阻断流程不改。
- 产品与技术知识库采用 L0–L2 渐进式披露：L0 为跨系统总览，L1 为子系统边界，L2 为实现细节；团队还可复用项目知识库中的经验证结论，但不假设自动掌握历史。

## 迭代计划与验收

1. **需求**。验证建单后停机待命，双平台均检查人工授权、版本与优先级，无授权不得编码。
2. **调度**。并发抢同一任务，模拟租约过期和重启，拒绝旧结果，检查团队容量和任务依赖。
3. **开发**。核对原生 Worker 在指定基线上执行，发布前在独立工作树复验候选。
4. **交付**。覆盖人工和工厂 PR、授权撤销、决策升级、原生审批及写入结果不明的情况。确认合并后再释放依赖。
5. **可观测性**。分别使用本地接收端和不可达端点验收。每两天复核知识读取、阶段成本与样本缺口。

## 执行与交付生产线

- 集中调度由引擎维护，Worker 按能力与容量拉取；Worker 维护心跳、租约、代次与对账，工作树由平台原生 `worktree` 提供，派单使用团队原生群。
- 交付采用独立轮询；`factory:merge` 与 `factory:repair` 标签分开处理，人工 PR 可被接管；风险规则优先于模型建议。
- Decision 或 Agent 建议独立且可选，只能升级风险，不能降级或放行；服务失败转人工。审批绑定候选 SHA，强制条件（检查、基线和保护规则）齐备才进入合并队列。
- 原生平台的合并队列优先；失败按类型分类恢复；合并后核对结果并释放依赖。

## 可观测性

- OTel 支持 metrics、traces、logs；OTLP 传输与查询分离，遥测只用于观测，**不能决定门禁**。
- 岗位、流程、知识库和工具持续复盘，结论沉淀到对应归属页；不包含具体部署地址、凭证或未经验证的开关。

## 从单项目启用

本仓库已选择三条生产线。其他项目在 `.factory/config.json` 合入下列字段，保留自己的基线、检查命令和受保护路径。填写真实仓库与操作员账号。GitLab 项目同时把两个平台字段改成 `glab`。默认团队来自项目配置，使用多团队时再指定 `pipelines.teams`。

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

从专用可信克隆的基线分支运行。提交策略文件，保持 `origin` 拉取和推送地址都指向对应的 github.com 或 gitlab.com 仓库。只读状态使用本地快照。写入前检查配置，策略发生变化时停止并同步各克隆后重启。工厂不会替操作者重置本地分支，远端基线前进后需快进同步。

1. `factory planning run` 或 `factory run` 在建单后停在 `planned`。未配置 `pipelines` 的项目沿用原流程。人工单也要有标题、目标、范围和验收标准。可以用以下正文起步。

~~~text
Type: feat
Goal: Help operators locate a blocked delivery
Scope: Show the gate name on the dashboard
Acceptance: A blocked row shows the gate name without revealing ticket text
Priority: P1
Team: web
Capabilities: js
Depends on: none
~~~

2. 预建 `factory:ready`、`factory:in-progress`、`factory:in-review`、`factory:blocked`、`factory:merged`、`factory:merge` 和 `factory:repair` 标签。授权人在内容定稿后添加就绪标签，修改后移除并重新添加。优先级默认 `P2`，依赖可写 `#12, #19`。`factory scan` 刷新本地快照，`factory pipeline status` 查看分配、代次和阻断原因。

3. `factory development run` 执行一批，可创建 PR 和写入标签。`factory start` 持续扫描并执行开发。需求线可单独用 `factory planning run --watch`。若需要交付写入，在评估分支保护后提交 `delivery.autoMerge` 为 `true`。此时常驻进程会轮询交付池，`factory delivery scan` 也会实际推进一次交付。

   提示：启动调度器之前，先在相应克隆中确认专用克隆位于干净的基线分支，并执行 `git pull --ff-only`；如果不能快进，先停下核对本地与远端的差异，不要强制重置或放弃本地修改。

## 多机与恢复

同一项目只运行一个调度端。所有机器连接该实例，禁止各自启动独立调度器抢同一需求池。`control.db` 保存领取、心跳、代次和候选。在 `factory storage status` 指向的持久目录备份，切换主机前停旧实例。没有跨调度器的分布式锁。

调度端使用 `factory start --scheduler --roster /private/workers.json`。名册为对象数组，每项包含 `id`、`token` 和 `teams`，团队结构同项目配置，令牌应为独立生成的长随机值。客户端默认回环示例为 `factory worker connect http://127.0.0.1:4319 --id worker1 --token-file /private/worker1`。名册、令牌和私钥使用库外绝对路径及 `0600` 权限。跨机指定 `--host`、`--cert` 和 `--key` 并通过 HTTPS 连接。

仅接入可信机器与代码。原生工作树不提供安全沙箱。调度端从单提交补丁重建对象，传输包须小于 1 MiB。发布前在独立工作树重新检查和评审，所以调度端也要安装对应 Agent。租约失效或复验失败时先核对工作树、远端 PR 与提交，再停调度器并用 `factory pipeline retry <key> <fence>` 或 `factory pipeline cancel <key> <fence>` 处理。已关联 PR 禁止直接重试。

## 交付与观测操作

人工 PR 同样需要授权人添加合并标签。`pipelines.delivery.escalation` 选择 `none`、`decision` 或 `agent`。选择 Decision 时复用项目 `approval`，无需运行审批 Agent。概率达到阈值转人工，超时或无效应答也转人工。同一候选、基线和策略复用结论。模型无法代替平台审批。缺少原生队列时按平台能力串行处理，远端写入不明时先对账。

只有本厂已登记的分支同时具备合并和修复授权且 CI 失败时才自动修复。重新检查、评审并核对远端版本后才推送。人工 PR、冲突、授权变化或超出修复上限均停止自动修复。

使用 `factory context` 读取索引，`factory knowledge read 1 path/to/detail.md` 按需读取第一个知识源中的内容。设置 `OTEL_EXPORTER_OTLP_ENDPOINT` 指向 OTLP/HTTP 接收端。`factory web` 可用 `FACTORY_PROMETHEUS_URL` 查询最近 48 小时的阶段执行总量。后端需将增量转为累计值。同一后端的多个项目会汇总，未知用量留空。
