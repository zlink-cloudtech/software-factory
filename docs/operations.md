# 软件工厂运行手册

<a href="operations.md">简体中文</a> · <a href="operations.en.md">English</a>

第一次使用请从 [README](../README.md#首次接入) 开始。日常操作在目标项目的 Git 根目录执行。完整参数见 `factory help`。

| 现在要做什么 | 直接查看 |
|---|---|
| 工单不再前进 | [查状态和恢复](#持续运行与恢复) · [回答规格问题](specification.md#clarify) · [查开发任务](pipelines.md#recovery) |
| 决定是否合并 | [人工确认](#合并门禁与人工批准) · [审批建议](#审批建议) · [单队列 PR](#交付方式) · [生产线交付](pipelines.md#deliver) |
| 安装或升级岗位 | [平台安装](#构建与安装) · [更新已有安装](#更新本项目) · [Orca 群](#orca-run) |
| 发布软件工厂版本 | [创建发布 PR 并发布到 npm](#package-release) |
| 调整项目设置 | [检查与权限](#配置与权限) · [运行器](#运行器选择) · [知识库](#产品与架构知识库示例) · [文档语言](#文档语言) |
| 监控工厂和工单 | [控制台、监控看板与只读接口](#web) |
| 查历史记录 | [存储位置与备份](storage.md) · [复盘与交付物验收](evolution.md) |

<a id="package-release"></a>

## 发布软件工厂版本

在软件工厂源码仓库中运行以下命令。需要本机安装 pnpm，并通过 GitHub CLI 登录有权推送分支和创建 PR 的账号。将 `patch` 换成 `minor` 或 `major` 可递增对应的版本号。

```sh
pnpm release patch
```

命令从最新的 `origin/main` 读取版本，在临时工作树里更新 `package.json`，推送 `release/v<version>` 分支并输出发布 PR 的链接。当前工作树可以继续使用。如果分支已推送但创建 PR 失败，在远端 `main` 的版本号仍相同时重跑同一命令即可继续。已有对应的开放 PR 时，命令会返回原链接。

等发布 PR 通过必需检查并合入 `main` 后，给该 PR 的合并结果打上与 `package.json` 一致的标签。下方以 PR #123 和版本 1.2.3 为例。

```sh
git fetch origin main
release_sha=$(gh pr view 123 --json mergeCommit --jq '.mergeCommit.oid')
git tag -a v1.2.3 "$release_sha" -m "Release v1.2.3"
git push origin refs/tags/v1.2.3
```

[Release 工作流](../.github/workflows/release.yml)会校验提交和版本号，运行检查，再发布到 npm。

## 持续运行与恢复

**先区分两种队列。** 打开 `.factory/config.json`。如果启用了 `pipelines`，`factory status` 跟踪需求，发布 Issue 后改用 `factory pipeline status` 跟踪开发任务。未启用时，`factory status` 就能一路查到合并结果。

```sh
factory status
factory storage status
```

从第一条命令找出工单的 `id`、`state` 和 `attempt`。第二条命令的 `dir` 是下文的 `<state>`。例如 `APP-128` 第一次尝试的阶段记录在 `<state>/runs/APP-128/1/events.jsonl`。找不到目录时先[核对项目存储](storage.md)。

| 工单状态 | 下一步 |
|---|---|
| `queued` | 看是否还有空闲名额、依赖是否全部 `merged`，再确认有进程在处理队列 |
| `running` | 查当前阶段。进程中断时按下方重启说明核对 |
| `needs-clarification` | [逐题答复](specification.md#clarify)，本轮答完才重新入队 |
| `planned` 或 `candidate` | 转到[生产线](pipelines.md)查 Issue 授权或候选复验。不要重复建单 |
| `needs-human` | 等操作员[核对候选并决定](#合并门禁与人工批准)。重启不会跳过确认 |
| `merge-queued` | 已排队集成，保持常驻进程运行或重新执行 `factory run`，无需重复批准 |
| `pr-ready` 或 `pr-open` | [创建或同步 PR](#交付方式)。远端合并后还要核实本地基线 |
| `held` | 先看拦截原因。常见原因有规格证据不全、Issue 发布失败、改到保护路径、修复次数耗尽或集成冲突 |
| `failed` | 查 `error.json` 和阶段记录，核实运行器、超时设置和必需的资料 |
| `rejected` | 已终止。若仍需交付，用新编号建单，检查依赖旧编号的任务 |
| `merged` | 已完成，依赖它的工单可以继续 |

### 首次启动单队列前

1. **确认发布目标。** 规格通过后，工厂默认用 `gh` 向 `origin` 创建 GitHub Issue。核对仓库和登录账号。如果不想发布，在 `.factory/config.json` 中将 `issues` 设为 `{"provider":"none"}`。运行器仍可能访问网络。
2. **跑通项目测试。** 核对 `baseBranch`，在本机运行项目测试。`check` 默认执行 `npm test`。其他命令按参数拆成数组，例如 `["go","test","./..."]`。候选代码可能在批准前执行，请先核对[检查权限和保护路径](#配置与权限)。
3. **检查初始状态。** 审阅安装产生的文件，按项目约定提交共享文件、配置和 `.gitignore`。此时 `git status --short` 应没有输出，新项目的 `factory status` 应返回空队列 `[]`。

<a id="single-queue"></a>

### 操作员登记单队列工单

新项目先[核对单队列设置](#首次启动单队列前)。收到 Codex 或 DSH 会话整理的草案后，先核对是否已有同一需求。由操作员选用未占用的编号，把示例替换为确认过的内容。已从 Issue 调度开发的项目请走 [Issue 入口](pipelines.md#ready)，避免重复登记。

```sh
factory add APP-128 "Filter orders by date" \
  "Include both dates in store time. A single day includes every order that day. Clearing dates keeps other filters. Leave exports unchanged." \
  --type feat --require-human
factory status
```

在队列中查到工单后，把编号发回给提需求的人。`--require-human` 让这张工单在合并前等待人工确认。若没有常驻进程，先核对其他待办，再启动 `factory run`。它会处理队列中所有可执行的工单。

### 选择运行方式

启动前确认当前分支与 `baseBranch` 一致，工作树干净，没有未完成的合并或变基。每个项目只启动一个队列协调进程。用 `--after` 声明依赖时只能引用已登记的工单，多个编号用逗号分隔。

- **处理一批**。`factory run` 处理当前可执行工单后退出。如果存在 `held`、`failed`、`needs-human` 或 `needs-clarification`，退出码为 1。仅有 `rejected`、`pr-ready` 或 `pr-open` 不会导致非零退出。
- **持续接单**。`factory run --watch` 持续轮询。用 Ctrl+C 停止。收到 `SIGINT` 或 `SIGTERM` 时退出码分别为 130 和 143。
- **只看进度**。运行 `factory web`，打开[只读控制台](#web)。查看工单不会启动队列。

<a id="web"></a>

### 使用控制台和监控看板

在任意目录运行 `factory web`，默认汇总[同一存储根下的已登记项目](storage.md#board)。在项目根目录运行 `factory web --current`，可单独查看此项目、执行配置和知识库入口。服务只监听 `127.0.0.1`，默认端口 4317，`--port 0` 自动选端口。按 Ctrl+C 关闭。

- **总览**（`/`）。动图根据当前工单切换状态，执行中才传送包裹。暂停动图只影响本页。本机已连接表示能读到数据，不能据此判断调度进程是否存活。
- **工单管理**（`/tickets`）。按状态、类型或编号筛选，点工单查看前置依赖和本次执行记录。“待处理”包含待人工确认、待澄清、已拦截、执行失败、待创建 PR、自动合并受阻或结果未知的 PR，以及远端已合并、待本地同步的工单。人工确认仍由操作员在终端完成。
- **工厂监控**（`/monitor`）。在新标签页打开独立看板。选择阶段查看累计耗时、P95、失败和用量。阶段和群派单指标对比相邻两个时段，包含所有执行尝试，缺失用量显示为横线。工单状态按每张工单当前尝试统计，派单明细可翻阅全部时间的记录。运行洞察（`/insights`）仅显示“敬请期待”。

控制台默认每 5 秒更新，监控看板默认每 15 秒更新。可在右上角调整间隔或选“手动”。连接中断时保留上次成功读取的列表，检查本机服务后点“重试”。

**接入已有看板。** 启动前可设置 `FACTORY_DASHBOARD_URL`，例如 `FACTORY_DASHBOARD_URL=https://grafana.example.org/d/factory factory web`。此时 `/monitor` 跳转到指定地址，本地接口仍可使用。使用 HTTPS，回环地址也可用 HTTP。含登录信息、查询参数或片段的地址无效，仍使用内置看板。跳转不会转发本机项目标识，也不会为外部看板配置数据源。指标采集见[生产线手册](pipelines.md#workers)。

**本机只读接口。** 只接受 GET。汇总模式可用 `project` 传入当前 `projects` 列表中的短 ID，同名项目按 ID 区分。`--current` 模式省略此参数。标题可见，工单正文、路径和原始日志隐藏。

| 路径 | 返回内容 |
|---|---|
| `/api/console` | 当前与历史工单摘要、状态计数。单项目模式还含配置摘要 |
| `/api/ticket?id=APP-128` | 一张工单的脱敏详情、阻断原因和执行时间线。汇总模式必须同时提供 `project` |
| `/api/monitor?hours=48` | 工单状态、阶段和群派单统计。可选 24、48、168、720 小时，默认 48 |
| `/api/dispatches?page=1` | 群派单明细，时间倒序，每页 20 条，页码从 1 开始 |
| `/api/telemetry` | 可选 Prometheus 后端全部项目近 48 小时的阶段样本数，不接受参数 |
| `/api/board` | 兼容旧版的完整工单、统计和派单快照 |

### 将已核对的工单移到看板历史记录

操作员可在本机标注已有替代工单或另有交付记录的旧单。先核实替代关系、关联 Issue 和 PR，再用 `factory storage status` 确认当前项目使用 SQLite。打开 `/api/board`，从该项目的工单复制 `id`、`state`、`attempt` 和 `updatedAt`。在返回的存储目录 `dir` 中维护私有文件 `board-history.json`，用工单编号作键。以下是格式示例。

~~~json
{
  "APP-1": {"state":"held","attempt":1,"updatedAt":"2026-01-01T08:00:00.000Z","reason":"superseded","by":"APP-2"},
  "APP-2": {"state":"planned","attempt":2,"updatedAt":"2026-01-02T08:00:00.000Z","reason":"delivered","pr":42}
}
~~~

- `superseded` 的 `by` 指向同一项目的另一张工单。`delivered` 表示已通过其他 PR 交付，`verify` 表示仍需补验收，两者都填写正整数 `pr`。看板不联网核验。仅 `merged` 和 `rejected` 可直接用 `closed`。
- 只接受 `held`、`failed`、`planned`、`candidate`、`merged` 和 `rejected`。编号、状态、尝试次数与更新时间须匹配。移除标注、工单更新或文件无法解析时，受影响的工单回到当前列表。
- 有匹配项时，工单管理默认显示当前工单，切换到历史记录可按原状态筛选。搜索框支持 Issue 编号，例如 `#42`。`/api/board` 保留全部工单与总计，另列 `currentStats` 和 `historyStats`。标注不改变工单、依赖、审批、复盘或 `factory run` 退出码。

### 重启与重试

确认旧进程已退出再重启。重启会恢复队列。对中断后遗留的 `running`，协调器核对已记录的本地集成提交。确认已合入则记为 `merged`，否则记为 `failed`，不会自动重放。

`NO_CHANGES` 会让工单进入 `held`。若实现为空，检查获派目录、目标文件和忽略规则。若修复为空或撤销了全部交付，核对上一轮候选和检查反馈。引擎保留现场与已有候选，不创建空提交。

先排除故障。普通工单只有在 `held` 或 `failed` 时才能用 `factory retry APP-128` 重新排队。它保留已存的规格和问答，下次运行使用新的尝试和工作树，旧批准不会沿用。外部分配的开发任务按[调度器恢复步骤](pipelines.md#recovery)处理。

队列保存在 SQLite 中，旧项目迁移前沿用 `.factory/state/queue/`。确认旧进程退出后再启动，不要手动删锁或改写状态。`--watch` 退出时，待审或已入队的开发工作树可能保留。重启能恢复队列，但不会自动接管和清理旧工作树。对照该次尝试的 `workspaces.jsonl` 和 `git worktree list` 或 Orca 工作树列表，确认候选已处理、无进程使用、无需保留现场后再由原提供方清理。

## 合并门禁与人工批准

本节适用于**单队列**。工单到达 `needs-human` 时，开发名额已经释放。只有获授权的操作员能在本机终端确认候选提交。机器人不能代签、读写审批凭证或修改工单状态。

### 核对哪次提交

1. 执行 `factory status`，在 JSON 中找到对应 `id` 且 `state` 为 `needs-human` 的工单。记录 `attempt`、`base`、完整 `head` 和 `merge.reasons`。请使用工单的候选 `head`，不要用当前检出分支的 HEAD。
2. 将实际提交代入 `git diff <base> <head>`，亲自核对范围与风险。打开 `<state>/runs/<id>/<attempt>/policy.json`，按其中的 `round` 查阅同目录下 `<round>-check.json` 和 `<round>-review.json`，逐项核实验收条件、检查结果与评审疑点。CLI 不会代替人判断内容是否正确。
3. 在本机交互终端选择下面一个动作。将 `HEAD_SHA` 换成完整的 40 或 64 位小写提交 ID，`REASON` 换成非空的单行理由，最多 2000 字符。理由会留档，不要填写秘密。

| 决定 | 命令 | 核验通过后 |
|---|---|---|
| 批准 | `factory approve APP-128 --head HEAD_SHA --reason "REASON"` | 进入 `merge-queued`，等待最新基线上的集成检查 |
| 拒绝 | `factory reject APP-128 --head HEAD_SHA --reason "REASON"` | 进入 `rejected`，工单终止 |

标准输入和标准错误都要连接交互终端。按提示逐字回输动作、工单号和提交前 12 位，例如 `approve APP-128 0123456789ab`。其他输入取消。引擎在批准前核验尝试、候选分支、检查与评审记录摘要及配置。`human.json` 保存本机用户名、动作、提交、理由和时间。

### 哪些变更会停下来

评审岗只记录证据。项目的 `merge` 策略和实际差异决定是否需要人工确认。以下是默认配置。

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

例如，在默认规则下，只改普通文件，新增 250 行、删除 150 行，合计正好 400 行，不触发行数门槛。再多改一行就会转人工。若改动的是受保护文件，即使只有一行也会被拦截。

## 交付方式

单队列的 `delivery.mode` 默认为 `local`。集成检查通过且基线未移动时，引擎只快进本地基线，不会推送。Issue 发布由[规格配置](specification.md)独立控制。要通过 GitHub PR 交付，可在共享配置中加入以下字段。

```json
{"delivery":{"mode":"pull-request","autoMerge":false}}
```

`pull-request` 下禁止直接快进，即使 `merge.mode` 为 `auto` 或候选已经人工批准也一样。集成检查通过后进入 `pr-ready`，原始候选提交保持不变，本地基线不动。

单队列 PR 仅支持 GitHub。本地配置不能取消 PR 要求或更改目标基线。先核对发布范围、Git 署名和 `origin`。拉取和推送必须指向同一个 GitHub 仓库，使用 HTTPS 或 SSH，本机 `gh` 需已登录。工厂无法替你识别私有内容。

| 当前情况 | 操作员怎么做 |
|---|---|
| `pr-ready` | `factory pr open APP-128` 推送独立分支，创建或复用完全匹配的 PR。只上传原候选和已有历史，临时集成提交留在本地 |
| 开 PR 前远端基线前进 | `git pull --ff-only` 后重试 `factory pr open APP-128`。回到 `merge-queued` 后用 `factory run` 复验，再开 PR |
| `pr-open` | 等待 GitHub 审查和合并。不要追加提交、变基或点击 Update branch，工单绑定了候选 SHA |
| GitHub 已合并 | 在基线分支运行 `git pull --ff-only`，再执行 `factory pr sync APP-128`。确认目标分支、PR 头、合并状态及本地包含合并结果后才标为 `merged` |

PR 头与合并结果的 SHA 可以不同。若开 PR 后必须重新集成且原候选仍匹配，关闭旧 PR，再执行 `factory pr sync APP-128` 将它记为 `rejected`，从新基线另建工单。若候选已变，核验中止，由维护者核对历史。

### 低风险 PR 自动合并

单队列的 `"autoMerge": true` 仅适用于 `pull-request`，默认关闭。只能在共享配置中开启，开启后本地不能改写检查、保护路径、语言或合并策略。

操作员执行 `factory pr open <ID>` 后，引擎尝试合并无需人工确认的工单。`factory run` 在空闲时再次检查，`factory run --watch` 空闲时对同一工单最多每分钟检查一次。曾要求人工确认的候选即使已在本地获批，仍需在 GitHub 上人工合并。外部创建的 PR 不受工单调度器管理。

自动合并要求同仓库、同候选提交、基线未移动、非草稿且可合并。GitHub 生效的规则集必须强制 PR 和最新基线检查，无绕过者、无额外审批要求，每个必需检查都须由指定应用成功完成。检查未结束、证据缺失或无法确认时保留 `pr-open`。远端成功后仍须同步本地基线并执行 `factory pr sync <ID>`。

## 审批建议

审批建议给出变更需要专家复核的概率（0 到 1）。它不能批准或否决工单、改变排队顺序、触发合并或替代人工确认。

单队列项目可在共享或本地配置中设置 `approval`。不配置就不会请求建议。启用生产线时必须使用共享配置，另见[交付风险复核](pipelines.md#deliver)。

```json
{
  "approval": { "provider": "decisionsApi", "model": "typesafe/jev-1.13", "auto": false }
}
```

操作员只能对处于 `needs-human` 的工单执行 `factory advise APP-128`。设为 `"auto": true` 后，引擎还会在候选进入 `needs-human` 前请求一次建议。**请求可能计费。**

| 提供商 | 模型 | 密钥环境变量 | 接口 |
| --- | --- | --- | --- |
| `decisionsApi` | `typesafe/jev-1.13` | `DECISIONS_API_KEY` | `POST https://decisions-api.dev/v1/systemone` |
| `systemOne`（兼容旧配置） | `jev` | `SYSTEM_ONE_API_KEY` | `POST https://system-one.dev/v1/systemone` |

启动前用密钥管理器注入所选提供商的密钥。不要把密钥写入项目文件、命令历史或机器人提示词。工厂不会把密钥交给机器人，不混用密钥，也不回退到其他提供商。

工厂只发送模型名、固定问题、变更行数和文件数、二进制与风险标记、检查是否通过及人工确认方式。源码、路径、工单内容与评审原文均留在本地。

模型须支持 `noul`。各提供商的响应格式不同。

- [Decisions API](https://decisions-api.dev/docs) 要求 `code` 为数值 `0`。工厂从 `data.result.model` 读取模型名，从 `data.result.answers.escalate.noul` 读取概率，详见[快速入门](https://decisions-api.dev/docs/quickstart?model=typesafe%2Fjev-1.13)。
- [System One](https://docs.system-one.dev/en/docs/api) 直接在根对象返回 `model` 和 `answers.escalate.noul`。

控制台的工单详情显示建议。每次尝试的回执写入 `<state>/runs/<id>/<attempt>/approval-advice.json`，仍可读取旧的 `system-one.json`。候选、策略摘要、提供商和请求模型均相同时，工厂复用成功回执。

- **成功** — 回执分别显示请求模型（`requestedModel`）和服务实际返回的模型名（`model`）。两者不同时，`status` 仍为 `ok`，但不能据此确认服务使用了请求的版本。
- **失败** — 缺少密钥、超时、服务报错或响应无效时，`status` 为 `unavailable`。工单仍待人工确认，可手动重试。

## 构建与安装

接入已有项目用 `factory install`。需要单独分发插件时才用 `factory build`。安装会在临时目录构建，不读取或改写现有的 `dist/`。插件依赖 PATH 中的 `factory` 命令。

确认当前用的是哪份 CLI 时运行 `factory --version` 或 `factory -V`。两条命令等价，在标准输出打印一行 `<包名> <版本号>`，例如 `@zlink-cloudtech/software-factory 0.8.1`，退出码为 0。包名和版本来自实际执行的那份 CLI 所在包的 `package.json`，按全局安装、npx 或本地源码运行的方式报告，不读取当前目录的 `package.json`。这条命令可在任意目录运行，不要求已初始化的项目，忽略 `--state-dir`，不读写 `.factory/` 或 `FACTORY_HOME`，不联网，也不发送遥测。`-v` 和 `version` 不是有效的版本命令。`package.json` 缺失或缺少 `name`、`version` 时，命令不输出标准输出，在标准错误给出中文错误并以非零退出码结束。安装或更新后用它确认 `factory update` 的结果。

安装前可加 `--dry-run` 查看写入计划。多个平台可共存。安装器保留非托管的 `AGENTS.md`、`orca.yaml` 和 `.agents/plugins/marketplace.json`。若托管文件有本地修改，先备份和核对差异，再处理冲突。

| 平台 | 项目内安装内容 |
| --- | --- |
| `orca` | 项目级 `orca.yaml`、`.factory/tools/orca/bots/<role>/SOUL.md` 与 `SKILL.md` 七份岗位定义、原生侧栏 `orca-plugin.json` 与 `panel/index.html` |
| `codex` | `.codex/agents/` 下七个岗位 TOML，项目 `.agents/plugins/marketplace.json`（已存在则保留），`.factory/tools/codex/` 下 `plugin.json`、`.codex-plugin/plugin.json` 和 `skills/` |
| `dsh` | `.factory/tools/dsh/` 下 `package.json`、`cordis.patch.yml` 与 `skills/<team>-dsh-<role>/`，不写入 `.agents/skills/` 下的七个岗位技能 |

项目技能入口在 `.agents/skills/<team>-factory-<platform>/SKILL.md`，安装记录在 `.factory/installs/<platform>.json`。运行 `factory init` 会补齐忽略规则，保留原有配置。若要切换运行器，请核对[实际配置](#运行器选择)。

### 更新本项目

升级 CLI 后先在项目中执行 `factory update agents --dry-run`。核对后用 `factory update agents` 更新全部已安装平台。旧写法 `factory update [target]` 仍可用。

省略目标时先预检所有已安装平台，全部通过后才依次写入。若写入期间失败，已更新的平台不会自动回滚。默认使用当前 CLI。`--latest` 会从 npmjs 临时获取新版 CLI，不替换全局安装。`--latest --dry-run` 仅列计划，不联网。

| 只更新一个平台 | 影响和恢复 |
|---|---|
| `factory update agents codex` | 刷新项目代理和插件源。加 `--activate` 重新注册本地市场并刷新插件缓存。激活失败时项目文件已更新，核对来源后重试 |
| `factory update agents dsh` | 先检查已链接的配置，保留登记和链接。旧技能包也会获得 Agent Preset。重启 DSH 并新建会话后使用 |
| `factory update agents orca --team-name MyName` | 核对当前绑定，更新项目、已绑定的技能和托管的 `SOUL.md`，保留 `bot.json`、ID、会话和群。仅安装项目文件时只更新项目 |

显式选择 `orca` 才能用 `--team-name` 或 `--bot-prefix`，可同时使用。它们只核对当前绑定，不能改名或切换团队。未绑定、参数重复或名称不符会在下载和写入前停止。旧团队先看[项目团队实例](#项目团队实例)。

### 平台原生启用

Codex 和 Orca 默认写入项目文件。如需同时调用本机的插件管理器，使用 `factory install codex --activate` 或 `factory install orca --activate`。Codex 将项目登记为本地市场并安装插件。Orca 如果要求审批，请核对来源、权限和内容，用它提供的指纹执行 `factory install orca --activate --approve <fingerprint>`。插件内容变化时旧指纹会失效。

`factory install codex` 生成的 `.factory/tools/codex` 是 Codex 原生插件目录，用户在 Codex 原生插件市场中选择启用。

`factory install orca` 生成原生侧栏 `orca-plugin.json` 与 `panel/index.html`。安装后在项目运行 `orca plugin install ./.factory/tools/orca`，批准指纹后启用静态岗位与流程侧栏。侧栏只展示岗位与流程参考，实时进度使用 `factory web`。

#### DSH 预设和技能

在目标项目运行 `factory install dsh`。默认只向 DSH 的 `web` profile 注册一个本地插件，预设和技能都来自 `.factory/tools/dsh`，请保留此目录。重启 DSH Web 并新建会话。内置预设和默认模型保持原样，工厂技能仅挂载在工厂预设内。

在 DSH Web 新建会话，选择 Agent Preset **Software Factory · standard**（默认团队，ID 为 `software-factory.standard`）。例如，请协调员分别委派产品与技术规划，再汇总差异。协调员通过原生 `subagent` 的 `agent_preset` 委派 `spec`、`tech`、`build`、`review` 和 `repair`。每个岗位也可手选。`approve` 仅供人工按需选择，用于整理证据，无审批权。需要 DSH 共享任务板时，在会话中开启 Team。插件将岗位技能和预设一起注册，保留你的默认预设、模型和权限配置。

子任务共享当前工作区。仅在已分配的隔离工作树里授权实现或修复。其他岗位的预设不添加写文件和 Shell 工具。手选预设无法强制只读，宿主插件可能提供额外工具，请核对 DSH 会话的实际权限。启用生产线时，交付由 `factory start` 调度 `dsh headless` 并执行机器门禁，Team 任务板不触发提交或合并。

#### Headless、更新与移除

需要命令行岗位时单独运行 `factory install dsh --profile headless`。它只注册到 `headless`。这个入口沿用逐岗调度和默认模型，不提供预设选择参数。配置好模型后，可从项目根目录试用只读岗位。

```sh
dsh headless --json --permission-mode read-only --approval-policy never 'Load standard-dsh-spec and list questions to clarify before exporting a report'
```

- 用 `factory install dsh --dry-run` 查看项目计划。预览不调用 DSH。`--project-only` 只部署项目文件，不注册新链接。已链接的目录仍受保护。
- 用 `factory update agents dsh` 原地刷新旧插件，保留登记和链接。多个 profile 共用同一目录时先统一更新，再按需安装。已在运行的会话需要重新打开。
- 工厂写入前会检查受管文件和 DSH 有效组合。若提示冲突，先备份个人修改，用 `dsh --profile web --dump-config` 在本机核对同名预设、重复 ID 和禁用补丁。恢复受管文件及原有链接，或选择独立 profile。不要把完整配置贴到公开工单。
- 移除时按目标执行 `dsh plugin --profile web remove software-factory-standard-dsh` 或 `dsh plugin --profile headless remove software-factory-standard-dsh`。保留其他 profile 还在用的目录。自定义团队请替换包名中的 `standard`。

<a id="orca-run"></a>

## 用 Orca 执行工单

**排程失败、超时或回执不明时，先排除重复派单。** 对照 `<state>/runs/<id>/<attempt>/room.jsonl`、Orca 原生自动化记录与群消息。确认旧排程不会再执行、机器人已停且工作树已核查，再决定是否重试。

| 你要核实什么 | 怎样查 |
|---|---|
| 本机的七个岗位是否可用 | `factory bots --native` 查 ID 和暂停状态，`factory bots` 查托管技能和身份文件 |
| 群和接待人是否正确 | `factory group --dry-run` 查成员和默认回复人。缺成员先[检查绑定](#绑定群同步与升级) |
| 群内能否登记需求 | `factory intake --check` 核对入口，再看[群消息示例](#在群里提需求和查进度) |

只安装项目文件可用 `factory install orca --project-only`。任何岗位使用 `orca` 执行工单时都需要已命名的活动实例、七个不同的机器人 ID 和对应的本机群。核验失败不会领取工单，也不会转到私聊。

### 项目团队实例

原有六岗 Orca 的机器人和群保持不变。升级时使用未占用的名称与前缀，例如 `factory install orca --setup --team-name Next --bot-prefix Next` 创建独立七岗团队。原地刷新无法确认新增技术岗的身份。切换后用 `factory bots --native` 与 `factory group --dry-run` 核对。

`--team` 选择团队模板，`--team-name` 决定群名前缀，`--bot-prefix` 决定机器人名前缀。例如下方命令使用 `standard` 模板，计划的群名是 **Payments Team**，协调员是 **Orders Coordinator**。

```sh
factory install orca --team standard --team-name Payments --bot-prefix Orders --dry-run
```

普通安装不发创建卡片，未注册的机器人显示 `pending`。活动实例保存在 `.factory/installs/orca.json`，替代旧的 `orcaBots` 映射。同一项目一次只启用一个实例。已有七岗但缺固定 ID 时，先核对名单再绑定。

### 准备原生机器人

普通终端执行 `factory install orca --team-name MyName --setup` 即可开始，不需要已有机器人或聊天会话。加 `--dry-run` 只预览七岗名称、用途和群名，不访问 Orca。`--setup` 不与 `--takeover`、`--wait`、`--bots`、`--project-only` 共用。

- **新团队**　工厂先检查本机名单。在 macOS 上，若 Orca 辅助功能能识别本机的空白表单，工厂会预填名称和用途。机主选择 Agent 并点击 **Create bot**。锁屏或控件无法识别时，按终端提示从 **Bots → + → New bot → Start from scratch** 创建。终端会等待新的 ID，按 Ctrl+C 可退出。
- **同名机器人或中途退出**　尚未绑定的同名机器人会让引导停止。若要保留它们作为其他团队，请换用新前缀。若要使用这些机器人，请核对七个名称并补齐缺少的岗位，然后用相同的团队名和前缀执行 `factory install orca --team-name MyName --bots --wait`。`--bots --wait` 只等待七个原生机器人就绪。群聊未同步成群时命令退出码为 1，输出中的 `group.status` 为 `pending`，按 `group.next` 的提示重试。
- **可选的创建卡片**　已经有机器人时，可先安装项目文件，再从该机器人聊天中运行 `factory bots --offer --agent dsh`。这条命令会向机主发出七张创建卡片。加 `--dry-run` 可只做预检。若卡片已经发出，请先处理卡片，避免重复创建。

### 绑定、群同步与升级

`--setup` 和 `--bots --wait` 均会核对七个唯一 ID、安装技能，再尝试同步原生群。两者都保留原来的 `SOUL.md`。普通 `factory install orca` 可以升级已绑定实例并同步群。`--project-only` 跳过原生同步。

- **先查群。** `factory group --dry-run` 通过 sqlite3 只读核对群名和七个 ID。默认群名不存在时，唯一一个成员完全相同的本机群也可复用，返回值中的 `expectedName` 表示预期名称。同名冲突或多个候选群都会阻止同步。
- **缺群时再创建。** 在 Bots → + → New group 手选七名成员，或运行 `factory group`。自动创建针对 macOS Orca 1.4.321，需要解锁屏幕、允许辅助功能并显示 Bots 侧栏。
- **锁屏时等待。** `factory group --wait` 先只读探测，解锁后核验，最多创建一次。Ctrl+C 停止等待。失败后先查群再重试。

Orca 设置中的 Project 关联与项目安装记录分别保存，改动任一方的关联不会自动改动另一方的记录。

仅在明确要替换机器人身份时使用 `--takeover`。它会将原 `SOUL.md` 备份到同目录的 `.<team>-factory-SOUL.<sha256>.bak`，保留 ID、群聊、模型和 `bot.json`。启动时若检测到同名机器人换了 ID，`factory bots --native` 会显示 `id-mismatch`，运行器在领取工单前停止。

多个团队可共存，每个项目一次启用一个实例。先停 watcher，使用 `--team-name` 和 `--bots --wait` 切回已注册的团队，然后重启。

### 在群里提需求和查进度

新建的群由本队 Coordinator 默认接待。打开群主对话，直接发送纯文字，无需提及机器人。已有群若由 Approver 接话，可先显式提及本队 Coordinator。提及其他岗位适合咨询，不会自动登记。只认工厂返回的工单 ID 和状态，拆分建议本身没有入队。

| 机主想做什么 | 群消息示例 | 核对结果 |
|---|---|---|
| 登记需求 | `提交需求：factory CLI需要支持查看版本` | 收到唯一的 `ORCA-…`、类型、入口和队列状态。歧义消息会先收到摘要和确认码，在 24 小时内用下一条消息回复 `确认提交 ABCD1234`，替换示例码。 |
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

### 原生群派单

启动前在项目根目录核对 `factory bots --native` 和 `factory group --dry-run`。确认各机器人有机主 Home、固定的群成员会话和所需的本机自动化权限。引擎只自动调度 `spec`、`tech`、`build`、`repair` 和 `review`。

使用 `factory workflow` 查看[流程契约](../src/contract.mjs)导出的岗位和名称。每次派单按以下顺序执行。

1. 工厂只让对应机器人的机主 Home 为自己的群席位安排一次性自动化（`--runs-in chat:<memberSessionId> --once`）。Home 不执行工单。Home 和自动化过程中禁止自行修改 SOUL、配置或记忆，禁止转派。
2. 原生群消息激活该岗位，指向本机临时任务文件。并行工单可能共享同一岗位会话，须逐次核对工单、轮次、岗位、权限与获派工作树。文件缺失时停止并报告。仅在该工作树执行，实际权限由 Orca 控制，只用于可信项目。
3. 岗位在群内直接给出最终回复，不 @ 其他成员，不复制知识库正文、临时任务内容或敏感资料。`review` 的回复只是证据，不决定流转。工厂读取本次群消息的回执。

## 配置与权限

共享配置位于 `.factory/config.json`。本机路径和模型选择可写入被忽略的 `.factory/local.json`。本地配置按顶层键覆盖共享配置，覆盖 `knowledge` 时应提供完整数组。修改配置后重启常驻进程。

本地不能启用或覆盖 `pipelines`。启用生产线后，`issues`、`approval`、`merge`、`delivery`、`protectedPaths`、`check`、`checkEnv`、`checkTimeoutMs` 和 `baseBranch` 都必须来自共享配置。

**信任边界是本机操作系统账户和执行环境。** 即使启用全人工审批，`check` 也可能在批准前运行候选工作树中的脚本和代码。工作树只隔离 Git 文件，终端确认和工作进程标记无法防范同一账户下的恶意进程。仅在可信项目运行，隔离敏感凭证。用 `protectedPaths` 保护关键测试、脚本和配置，或由可信的外部程序执行独立检查。

| 字段 | 初始值 | 用途 |
| --- | --- | --- |
| `team` / `baseBranch` | `standard` / 初始化时的分支 | 选择团队及本地合入分支 |
| `runner` / `runners` | `codex` / 未设置 | 默认运行器，以及按岗位覆盖的运行器 |
| `workspaceProvider` | 未设置 | 工作树提供方，可选 `orca` 或 `git` |
| `concurrency` / `maxRepairs` | 2 / 1 | 并行工单数 1–64，每单每次尝试的修复上限 0–50 |
| `pollMs` | 1000 | 常驻时的轮询间隔，单位毫秒 |
| `check` | `["npm","test"]` | 命令与参数数组，直接启动。候选及集成的静态检查通过后各执行一次 |
| `checkEnv` | `[]` | 额外允许检查进程继承的环境变量名 |
| `checkTimeoutMs` / `agentTimeoutMs` | 300000 / 1800000 毫秒 | 分别限制一次检查和一次岗位执行的时间 |
| `protectedPaths` | `[".github/",".env*"]` | 按项目增加保护路径。引擎始终保护 `.factory/` 和 `.gitmodules`，并拦截删除与类型变更 |
| `issues.provider` | `gh` | [规格通过后的发布目标](specification.md) |
| `maxSpecRepairs` | 2 | 每次尝试最多修正规格的轮数，范围 0 至 8 |
| `docs` | `{"languages":["en"],"primary":"en"}` | [文档语言](#文档语言)与译本配对 |
| `merge` | `risk-based` | 合并门禁，见[合并门禁与人工批准](#合并门禁与人工批准) |
| `delivery` | `{"mode":"local"}` | 集成后的交付方式，见[交付方式](#交付方式) |

检查进程默认只继承已有的 `PATH`、`HOME`、`TMPDIR`、`TMP`、`TEMP`、`LANG`、`LC_ALL`、`LC_CTYPE`、`SystemRoot`、`USERPROFILE` 和 `PATHEXT`。测试依赖 Java 时可追加 `"checkEnv": ["JAVA_HOME"]`。白名单只约束检查命令，岗位进程仍继承启动环境。

### 运行器选择

`runner` 指定默认运行器，可取 `codex`、`dsh`、`orca` 或 `command`。`runners` 按岗位覆盖默认值。下例让规格和修复岗位使用 DSH，其余岗位使用 Codex。

```json
{
  "runner": "codex",
  "runners": { "spec": "dsh", "repair": "dsh" },
  "dshPatches": { "spec": "spec.patch.yaml", "repair": "repair.patch.yaml" }
}
```

`dsh` runner 默认使用用户本机的 DSH 默认模型，发行包不再内置模型补丁。`dshPatches` 是可选的逐岗补丁路径，相对项目根目录解析，不配置时沿用用户默认模型。`workspaceProvider` 可选 `orca` 或 `git`，默认 `runner` 为 `orca` 时使用 `orca worktree`，其余 headless runner 使用 `git worktree`。

规格阶段只读，包括 `spec-fix`。运行器从首行的 `FACTORY_SPEC_PHASE` 与 `TYPE` 识别阶段和类型，按提示返回 JSON。代码阶段只有 `build` 和 `repair` 获得工作区写权限。

自定义程序使用 `"runner":"command"` 和 `"command":["my-agent","--stdio"]`。从标准输入读取提示词，将最终结果写到标准输出。程序按 `FACTORY_ROLE` 区分岗位，自行落实 `FACTORY_PERMISSION` 权限。

## 产品与架构知识库示例

`factory context` 只读取本地资料，输出引用和缺口，不调用模型。单队列会按查询词在目录中查找相关 Markdown。启用生产线后只加载入口索引，按需用 `factory knowledge read 1 index.md` 读取第一个知识源的指定文件。

下面的配置使用本仓库已有的[产品示例](product/index.md)和[架构说明](architecture.md)。只接入获准使用的目录，尤其注意第二项覆盖整个文档目录。

```json
{
  "knowledge": [
    {"kind":"product","root":"docs/product","entry":"index.md","required":true},
    {"kind":"architecture","root":"docs","entry":"architecture.md","required":false}
  ]
}
```

`root` 可用绝对路径或相对项目的路径。`entry` 是库内相对路径，避开符号链接和 `..`。设为 `required: true` 的入口缺失、不可读或为空时会阻止启动，岗位执行前也会复查。先核对实际引用，确认内容足以回答工单问题。

## 文档语言

`factory init` 为新项目设置英文单语。旧项目省略 `docs` 时也只用英文。工厂仓库以中文为主文，英语为附属语言。对话语言、运行器和列表顺序不决定主语言。

在 `.factory/config.json` 中设置顶层 `docs` 对象。下表给出该对象的完整取值。在 `.factory/local.json` 覆盖时也要给出整个对象。

| 目标 | `docs` 值 | 主文与译本 |
|---|---|---|
| 仅中文 | `{"languages":["zh"],"primary":"zh"}` | 中文 `guide.md` |
| 英文主文 | `{"languages":["en","zh"],"primary":"en"}` | 英文 `guide.md`，中文 `guide.zh.md` |
| 中文主文 | `{"languages":["en","zh"],"primary":"zh"}` | 中文 `guide.md`，英文 `guide.en.md` |
| 增加法语 | `{"languages":["en","zh","fr"],"primary":"zh"}` | 中文 `guide.md`，英文 `guide.en.md`，法文 `guide.fr.md` |

`languages` 必须是非空列表。标签转为小写后不能重复，`primary` 必须在列表中。主文不带语言后缀。每个译本都从主文翻译，使用同目录的 `X.<language>.md`。切换主语言前先安排主文与译本的迁移和入链修复。修改配置不会翻译、重命名或删除已有文件。

### 检查配对

在项目根目录运行 `factory docs check`。命令只读，无需 `--dry-run`。输出 JSON 中的 `policy` 是生效配置，`files` 是检查到的文件数，`ok` 是检查结果。配对失败时退出码为 1，按 `issues` 中的路径和消息修复后重试。配置无效时先修正配置。

- **全量检查**覆盖根 `README.md`、`docs/` 及 `.agents/notes/` 下 `proposed/`、`implemented/`、`rejected/` 中的 Markdown。跳过 `AGENTS.md`、归档和临时证据。启用新语言会显示已有主文缺少的译本。
- **文件名**使用大写 `README`、小写 `.md` 和小写语言后缀。检查器识别配置中的语言及 `en`、`zh`。全量检查忽略已有的主语言后缀文件或未启用的英中译本。工单新增或修改这些文件时会报错。
- **工单检查**在候选和集成阶段读取本次变更涉及的 Git 版本及配对文件。`--kind readme` 还检查本次改动的子目录 README。主文有实质改动时，需在同一工单同步所有启用的译本。比较改动时忽略空行和行尾空白，不能只在译文末尾加空格来通过检查。允许单独修正译文。检查失败时先处理阶段记录里的 `docs.issues`，本轮项目检查不会执行。
- **验证边界**包括主文与译本是否齐全、内容是否为空，以及常见 Markdown 标题层级、列表类型和数量、表格形状、代码和链接是否对应。检查器不判断实际写作语言。独立评审者核实事实、术语、翻译语义、链接可达性和锚点，但只给证据和建议，不决定流转。

### 笔记流转与引用

`factory docs init --dry-run` 预览缺失路径。去掉预演参数会补齐四个状态目录，每个状态下分六类，保留已有文件。内置英文与中文模板，需要自行撰写的语言列在 `unsupported` 中。更换主语言前请先迁移已有文档。

`factory docs check` 还会报告 `notes`、`archives` 和 `references`，计数可能重叠。它检查笔记路径与状态、归档完整性和[本地引用](documentation.md)。用完整基线提交运行 `factory docs check --base <sha>` 可识别未同步的译文和历史记录改写。CI 使用 PR 基线或主分支上一次提交。含义和事实归属仍需独立审查。

在维护分支上整组移动提案和译文，更新章节并修复入链。已提交且不再指导工作的决策，先用主文相对于仓库根目录的路径执行 `factory docs archive <path> --dry-run`，核实后去掉预演参数。命令写入归档日期、整组移动并将摘要记入 `.agents/notes/archive-lock.json`。所有改动放在同一份 PR。工人不能运行归档命令，普通工单门禁仍禁止删除文件。

## 构建插件和扩展团队

核心 CLI `factory` 只在工厂源码和 `npm pack` 生成的发行包里。`factory build` 根据 `teams/<team>.json` 渲染原生插件包，默认构建 `orca`、`codex`、`dsh` 全部平台到当前目录的 `dist/`，可只构建一个平台，并用 `--out` 指定输出目录。`dist/<platform>` 只是原生插件包，不含 `src/` 与 `bin/`，不能自举运行，各平台插件都复用 PATH 中的 `factory` CLI。

新增团队可参照 `teams/standard.json` 编写团队定义，保留协调员和六个模型岗位。在工厂仓库执行 `factory build --team billing` 构建示例团队 billing，随后在目标仓库执行 `factory install codex --team billing` 和 `factory init --team billing --runner codex`。已有项目需显式修改配置中的 `team`。
