# 一张工单在系统里怎样流转

<a href="architecture.md">简体中文</a> · <a href="architecture.en.md">English</a>

遇到“规格通过了，为什么没开始开发”或“检查已经通过，为什么又测一次”，先看项目是否配置了 `pipelines`。两条路径共用规格检查和开发能力，区别在于谁接手下一步，以及用什么记录确认完成。

[流程核心](#流程核心) · [隔离与工作树](#隔离与工作树) · [执行证据](#证据) · [平台适配](#平台适配面) · [新增平台](#扩展一个新平台)

## 流程核心

```mermaid
flowchart TD
  A["factory add"] --> B["spec → clarify → tech → spec-check"]
  B --> C{"spec-gate"}
  C -->|pipelines| D["Issue · planned"]
  D -->|factory:ready| E["scheduler → worker"]
  E --> F["candidate → PR / MR"]
  F --> G["delivery → done"]
  C -->|single queue| H["issue / skip → build → check → review"]
  H --> I["policy → merge-queued"]
  I --> J["integration-check"]
  J -->|local| K["fast-forward → merged"]
  J -->|pull-request| L["pr-ready → pr-open → sync → merged"]
```

图中只画成功路径。以日期筛选为例，产品岗确认“结束日也计入”，技术岗把它关联到实现和测试任务。独立评审者提供原文证据，引擎检查每个验收条件是否都有对应任务和证据。缺少时，流程会在写代码之前停下。

| 想追踪的行为 | 从哪个模块开始 |
|---|---|
| 工单如何进入流程 | [命令入口](../bin/factory.mjs)加载配置，[引擎](../src/engine.mjs)管理依赖、尝试与状态 |
| 如何从需求得到 Issue | [规划](../src/planning.mjs)保存草案，[澄清](../src/clarification.mjs)记录答复，[校验](../src/spec-schema.mjs)检查结构与证据，[发布](../src/issues.mjs)核对回执 |
| 单队列如何决定合并 | [策略](../src/merge-policy.mjs)计算风险。引擎负责串行集成，[PR 模块](../src/pull-request.mjs)和[自动合并模块](../src/auto-merge.mjs)核对远端 |
| 已授权的 Issue 由谁执行 | [生产线](../src/pipelines.mjs)连接[需求检查](../src/backlog.mjs)、[调度](../src/scheduler.mjs)和[执行端](../src/worker.mjs)。领取任务后，旧分配的结果不能代替当前结果 |
| 谁核对远端交付 | [候选复验](../src/candidate.mjs)、[交付](../src/delivery.mjs)和[修复](../src/repair.mjs)分别检查候选、合并条件和修复授权 |

## 阶段与权限

[团队模板](../teams/standard.json)定义岗位职责。[流程契约](../src/contract.mjs)用 `WORKFLOW` 说明阶段顺序，`permissionFor` 给出岗位权限，`botMap` 提供默认名称。使用 `factory workflow` 可以查看当前模板的映射。

- **规格阶段只读。** 即使调用修复岗处理 `spec-fix`，它也只能返回修订后的规格。能否进入开发取决于[规格检查](specification.md)和项目的交付方式。
- **引擎负责提交。** 只有代码阶段的 `build` 和 `repair` 能写获派工作树。岗位不得提交或切换分支。引擎检查分支、HEAD 和只读工作树是否干净。
- **评审和审批分开。** `review` 记录疑点。名称为 `approve` 的岗位没有审批权，能按需整理证据。生产线启用建议时也只能[提高复核要求](pipelines.md#deliver)。

## 隔离与工作树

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

## 独立修复

候选 `check` 的失败证据交给 `repair`。修复后引擎提交改动，并在新工作树重新验证。修复次数达到 `maxRepairs` 后仍未通过则进入 `held`。修复者不得自审，评审意见需另行跟进，不会触发自动返修。

Codex 和 DSH 每次调用启动独立进程。Orca 通过不同机器人隔离岗位，同一岗位跨工单和轮次复用固定群成员会话。每次派单都要重新核对工单与工作树，不能假设会话上下文已清空。

**失败发生的位置决定了恢复办法。** 空实现、空修复或全部还原会触发 `NO_CHANGES`。候选检查可以触发修复，集成冲突或集成检查失败则进入 `held`。运行器异常通常进入 `failed`。重启前先看[运行手册](operations.md#持续运行与恢复)。生产线的远端 CI 修复另需[修复授权](pipelines.md#deliver)。

## 证据

运行 `factory storage status`，用返回的 `dir` 替换 `<state>`。`attempt` 表示第几次尝试，`round` 表示本次尝试里的检查轮次。例如首次检查失败、修复一次后通过，可依次查 `0-check.json` 和 `1-check.json`。

每次尝试的证据写入 `<state>/runs/<id>/<attempt>/`，按执行进度生成。

- `events.jsonl` 记录阶段，`workspaces.jsonl` 记录工作树，异常时查看 `error.json`。
- `<round>-<role>.json` 保存岗位原文和提交。`<round>-check.json` 与 `<round>-integration-check.json` 保存检查命令、提交、结果和截断输出。
- `policy.json` 将策略结果绑定到工单、尝试、基线、候选分支和提交，记录配置及检查、评审文件的摘要。人工决定另存 `human.json`。引擎核对证据一致性，内容判断由人负责。旧记录中的评审结论或投票仅供历史追溯，不构成当前授权。

Orca 在同一目录的 `room.jsonl` 记录每次群派单的岗位、轮次、标记与可用的排程及回执标识。完整提示保存在本机临时文件，群消息只携带任务摘要、文件引用和派单标记。回执必须来自该次派单的成员会话，关联冲突即停止。

## 平台适配面

[安装步骤](operations.md#构建与安装)说明使用者会得到什么。扩展平台时，先区分生成插件、安装项目文件、执行岗位三个环节。插件里的 `workflow.json` 供核对流程，实际调度仍由共享 CLI 完成。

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

## 扩展一个新平台

1. 在 `src/adapters/targets.mjs` 增加一个渲染器，返回 `{ path, content, mode }` 列表，复用现有渲染函数和 `ctx`，不要复制 `workflow.json`。原生插件描述与技能放在 `src/adapters/native.mjs`，并让 `src/install.mjs` 对 `.factory/tools/<platform>` 与平台专属文件做投影。
2. 若新平台需要自己的工作树方式，在 `src/adapters/workspace.mjs` 增加一个 `workspaceProvider` 选项，实现 `acquire` 与 `release`，不要绕开引擎自建目录。
3. 若新平台需要独立调用方式，在 `src/adapters/runners.mjs` 增加 `runner` 分支，传入角色权限与提示。模型回复只当证据，不参与流程控制。
4. 复用共享 `factory` CLI，不要把 `src/` 或 `bin/` 复制进 `dist/<platform>`。
5. 用 `factory build` 生成产物，跑 `npm run check`，再在目标项目用 `--dry-run` 预览安装。

## 审批建议提供商

`src/approval.mjs` 统一管理审批建议策略，将建议回执与审批凭证分开。审批建议提供商与平台原生提供商相互独立。工厂读取密钥后将其从环境中移除，按白名单筛选并脱敏风险指标。每次 `POST` 使用 Bearer 认证，不跟随重定向，超时为 10 秒，响应大小上限为 64 KiB。`src/system-one.mjs` 保留旧接口。

按以下步骤为[审批建议](operations.md#审批建议)接入新提供商。

1. 在 `src/adapters/approval/` 新建适配器，固定接口地址 `endpoint`，用 `keyEnv` 指定专用密钥环境变量名。
2. 实现 `build(model, state)` 构造请求体，用 `parse(json)` 校验该提供商的响应并返回 `{ model, probability }`。格式兼容时可复用 `noul.mjs`。
3. 在 `src/adapters/approval/registry.mjs` 静态注册可信适配器。项目配置只能选择已注册的提供商，不能指定外部 URL 或加载脚本。
