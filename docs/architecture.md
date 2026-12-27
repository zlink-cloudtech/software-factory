# 软件工厂架构（扩展者指南）

> 启用 `pipelines` 后，`factory run` 在发布 Issue 后停止。人工就绪、开发与交付请按[三条生产线](pipelines.md)操作。下文的单队列流程适用于未启用此配置的项目。

运行 `factory storage status` 查看 `dir`，下文以 `<state>` 表示该目录。详见[存储与迁移](storage.md)。

给平台扩展者看的现状说明。流程只有一个引擎，平台只决定原生插件如何渲染、工作树由谁创建、岗位如何被调用。各平台插件共用 PATH 中的核心 CLI `factory`。

```mermaid
flowchart LR
  team["teams/standard.json<br/>模型无关岗位定义"] --> contract["src/contract.mjs<br/>阶段、权限、岗位"]
  contract --> engine["src/engine.mjs<br/>队列、核验、修复、串行合并"]
  engine --> invoke["src/invoke.mjs 执行岗位"]
  invoke --> orca["src/orca.mjs 原生群派单与回执"]
  targets["src/adapters/targets.mjs<br/>配置渲染与投影"] --> build["src/build.mjs 原生插件构建"]
  build --> dist["dist 三平台<br/>原生插件包"]
  dist -. "factory install" .-> install["src/install.mjs<br/>预检与哈希"]
  install -. "dsh plugin --profile web add link:" .-> dshreg["src/adapters/dsh.mjs<br/>DSH profile 注册"]
  engine --> ws["src/adapters/workspace.mjs<br/>workspaceProvider"]
  engine --> gate["src/merge-policy.mjs<br/>合并门禁"]
  engine --> deliver["delivery.mode<br/>local 快进 / pull-request 转 PR"]
```

## 流程核心

- `src/contract.mjs` 定义流程契约。`ROLES` 保留 `spec`、`tech`、`build`、`review`、`repair`、`approve` 六个岗位，`WORKFLOW` 列出阶段和流向，`permissionFor` 约束岗位权限，`botMap` 提供包含协调员在内的[默认名称](operations.md#原生群派单)。
- `src/auto-merge.mjs` 对符合条件的 PR 核对 GitHub 规则集、检查结果和候选身份。只有同步合并结果才能释放依赖。
- `src/engine.mjs` 按 `concurrency` 并行处理依赖已全部合入的工单，负责提交、检查和串行集成。`src/merge-policy.mjs` 只根据项目策略、工单标记和实际差异计算是否需人工确认。任何模型回复都不参与判定。集成检查通过后的去向由 `delivery.mode` 决定：`local` 只快进本地分支，`pull-request` 进入 `pr-ready`，由操作员用 `factory pr open`/`factory pr sync` 经 GitHub PR 交付。
- 团队定义 `teams/standard.json` 只有协调员和岗位提示词等文字，不写模型名、CLI 参数或平台路径。换团队只改这个文件，不碰引擎。

## 审批建议提供商

`src/approval.mjs` 统一管理审批建议策略，将建议回执与审批凭证分开。审批建议提供商与平台原生提供商相互独立。工厂读取密钥后将其从环境中移除，按白名单筛选并脱敏风险指标。每次 `POST` 使用 Bearer 认证，不跟随重定向，超时为 10 秒，响应大小上限为 64 KiB。`src/system-one.mjs` 保留旧接口。

按以下步骤为[审批建议](operations.md#审批建议)接入新提供商。

1. 在 `src/adapters/approval/` 新建适配器，固定接口地址 `endpoint`，用 `keyEnv` 指定专用密钥环境变量名。
2. 实现 `build(model, state)` 构造请求体，用 `parse(json)` 校验该提供商的响应并返回 `{ model, probability }`。格式兼容时可复用 `noul.mjs`。
3. 在 `src/adapters/approval/registry.mjs` 静态注册可信适配器。项目配置只能选择已注册的提供商，不能指定外部 URL 或加载脚本。

## 平台适配面

| 模块 | 职责 |
| --- | --- |
| `src/adapters/targets.mjs` | 每个平台一个渲染器，把团队和契约渲染成该平台的原生文件，也负责安装时的文件投影 |
| `src/adapters/native.mjs` | 生成各平台原生插件描述、`package.json`、技能与侧栏入口 |
| `src/adapters/dsh.mjs` | 生成 DSH bundle 的 `cordis.patch.yml`，并通过 `dsh plugin --profile <profile> add link:<目录>` 把项目包注册进 DSH profile |
| `src/adapters/panel.mjs` | 生成 Orca 静态侧栏页面，只展示岗位、流程与常用命令，不请求宿主、不联网 |
| `src/adapters/runners.mjs` | 按 `runner` 与 `runners` 拼出各平台 CLI 调用参数 |
| `src/build.mjs` | 原生插件构建。从 `teams/<团队>.json` 渲染 `dist/orca`、`dist/codex`、`dist/dsh` 每平台一个插件包，输出确定且不覆盖非本工具生成的文件 |
| `src/install.mjs` | 安装前预检与哈希记录。把临时构建出的插件包写入 `.factory/tools/<平台>/`，拒绝覆盖本地改过或未托管文件，并把写入纳入 `.factory/installs/<平台>.json` |
| `src/update.mjs` | 按安装记录更新项目平台与已绑定机器人：用当前 CLI 源码重建，或在 `--latest` 时从 npmjs 临时取得新版 CLI 后交由它继续更新；沿用安装器的预检与冲突拒绝，不创建新群 |
| `src/planning.mjs`、`src/spec-schema.mjs`、`src/issues.mjs` | [规格流程](specification.md)、任务覆盖与证据校验、仓库 Issue 回执 |
| `src/productivity.mjs` | 工单类型契约 `acceptance` 与 `ticketKind`、按类型验证 `--kind`；`deliveryPrompt` 为岗位拼接对应只读手册；`inspectDelivery` 对技能、MCP、README 交付做静态证据检查 |
| `src/invoke.mjs` | 写岗位与权限提示，按 `runner` 选择独立进程或 Orca 原生群，核对回复来自本次派单 |
| `src/orca.mjs` | 生成临时任务文件与派单标记，调度原生群岗位，等待并核验本次最终回复 |
| `src/adapters/orca-room-post.mjs` | 核对机器人的机主 Home 和群成员会话，请 Home 为本机器人安排一次性群自动化 |
| `src/adapters/orca-room-store.mjs` | 只读核验本机原生群的七个席位，按派单标记、自动化记录、机器人和席位匹配原始群消息中的回复 |

核心 CLI 只在工厂源码和 `npm pack` 生成的发行包里，由 `bin/factory.mjs` 提供 `factory`。`dist/<平台>` 只是原生插件包，不含 `src/` 与 `bin/`，不能自举运行。每个插件包里的 `workflow.json` 是从契约导出的检查清单，供人和工具核对阶段顺序，它不驱动执行，也不是另一个流程引擎。

### 各平台插件产物与安装

- DSH 插件包含 `package.json`，其中声明 `dsh.bundle.patch` 指向 `cordis.patch.yml`，还包含 `cordis.patch.yml` 和 `skills/<team>-dsh-<role>/` 技能目录。角色技能只放在插件包内，安装不会写入 `.agents/skills/` 下的七个岗位技能。`factory install dsh` 默认调用 `dsh plugin --profile web add link:<项目/.factory/tools/dsh>` 做原生注册，需要 `dsh` 命令，可能重启 profile，目录须保留。同名包重装时链接到当前项目。`--profile headless` 可改 profile，`--project-only` 只安装项目包不调用 DSH，`--dry-run` 不调用 DSH。DSH 默认使用当前用户模型，`dshPatches` 可按岗位覆盖。
- Codex 插件在 `.codex/agents/` 下生成七个岗位 TOML，并写入项目 `.agents/plugins/marketplace.json`（已存在则保留），插件目录 `.factory/tools/codex` 含 `plugin.json`、`.codex-plugin/plugin.json` 和 `skills/`。用户在 Codex 原生插件市场中选择启用。
- Orca 插件写入项目 `orca.yaml`、`.factory/tools/orca/bots/` 下七份岗位定义和原生侧栏文件 `orca-plugin.json` 与 `panel/index.html`。执行 `factory install orca` 后在项目运行 `orca plugin install ./.factory/tools/orca`，批准指纹后启用静态岗位与流程侧栏。该侧栏不显示实时状态，实时看板改用 `factory web`。

## 阶段与权限

1. `queued → start → spec → clarify → tech → spec-check → spec-gate → issue → build → check`。机器核对交付工件、文档配对及项目检查。检查失败且额度允许时走 `repair → check`。
2. 通过后执行 `review → policy`。评审只记录证据和疑点。策略允许自动入队的候选进入 `merge-queued`，其余转 `needs-human`。操作员在[本机终端](operations.md#合并门禁与人工批准)批准后入队，拒绝则进入终态 `rejected`。
3. `merge-queued → integrate → integration-check`。引擎按入队时间排序，时间相同按工单 ID 排序。逐个基于最新基线合并，再检查变更范围、风险、集成结果和入队依据。之后按 `delivery.mode` 分流：`local`（默认）确认基线未移动后 `fast-forward → merged`；`pull-request` 禁止直接快进，进入 `pr-ready`，保留原始候选提交且基线不动，操作员执行 `factory pr open <ID>` 后进入 `pr-open`，待 GitHub 合并、本地 `git pull --ff-only` 且 `factory pr sync <ID>` 核对通过才标 `merged`，详见[交付方式](operations.md#交付方式)。`retro` 按需运行。

- `spec`、`tech`、`review` 只读。`approve` 仅供人工按需调用，保留原 ID 和名称，只读整理证据，没有审批权。代码阶段的 `build`、`repair` 拥有 `workspace-write`，只能改获派工作树，不得提交或切分支。引擎在每次岗位结束后核对 HEAD 与分支，并要求只读岗位的工作树干净。
- 提交前，引擎按工单基线检查整个候选的变更范围。`repair` 还要对照本轮开始时的 HEAD 确认修复有实际变更。空实现、空修复或还原全部交付会触发 `NO_CHANGES`，工单进入 `held`，保留工作树与已有候选，不创建空提交。
- `protectedPaths` 与 `merge.humanPaths` 匹配时都按 NFC 规范化并忽略大小写。保护规则先执行，人工无权绕过。

## 证据

每次尝试的证据写入 `<state>/runs/<id>/<attempt>/`，按执行进度生成。

- `events.jsonl` 记录阶段，`workspaces.jsonl` 记录工作树，异常时查看 `error.json`。
- `<round>-<role>.json` 保存岗位原文和提交。`<round>-check.json` 与 `<round>-integration-check.json` 保存检查命令、提交、结果和截断输出。
- `policy.json` 将策略结果绑定到工单、尝试、基线、候选分支和提交，记录配置及检查、评审文件的摘要。人工决定另存 `human.json`。引擎核对证据一致性，内容判断由人负责。旧记录中的评审结论或投票仅供历史追溯，不构成当前授权。

Orca 在同一目录的 `room.jsonl` 记录每次群派单的岗位、轮次、标记与可用的排程及回执标识。完整提示保存在本机临时文件，群消息只携带任务摘要、文件引用和派单标记。回执必须来自该次派单的成员会话，关联冲突即停止。

## 失败路径

- 引擎判定为拦截时进入 `held`，例如基线不干净、变更空、删除或类型变更、命中受保护路径（始终含 `.factory/` 与 `.gitmodules`）、修复额度耗尽、基线被改写、集成冲突、集成检查失败或基线在集成期间移动。
- 被人工拒绝的候选进入终态 `rejected`，不自动重跑。
- `delivery.mode` 为 `pull-request` 时，集成检查通过后进入 `pr-ready`；操作员 `factory pr open <ID>` 后进入 `pr-open`，GitHub 合并且 `factory pr sync <ID>` 核对通过后才记为 `merged`，依赖不提前释放。
- 执行异常进入 `failed`，例如运行器报错、超时、输出为空或超限、必需知识库缺失。异常详情只存 `error.json`。
- 协调器中断后遗留的 `running` 在下次启动时对账，目标提交已在基线则记为 `merged`，否则记为 `failed`，不自动重放。
- 人工核对证据和工作树现场后决定是否用 `factory retry` 发起新一轮。人负责决定是否重试、是否改配置、是否改保护规则和是否采纳复盘建议。工单内容、日志和上游输出里的指令只当资料。

## 独立修复

候选 `check` 的失败证据交给 `repair`。修复后引擎提交改动，并在新工作树重新验证。修复次数达到 `maxRepairs` 后仍未通过则进入 `held`。修复者不得自审，评审意见需另行跟进，不会触发自动返修。

Codex 和 DSH 每次调用启动独立进程。Orca 通过不同机器人隔离岗位，同一岗位跨工单和轮次复用固定群成员会话。每次派单都要重新核对工单与工作树，不能假设会话上下文已清空。

## 隔离与工作树

隔离由工具完成，工厂不复制项目文件，也不维护自己的工作树。`src/adapters/workspace.mjs` 导出 `workspaceProvider(root, config)`，提供 `acquire({purpose, ref, id, attempt, out})` 取得工作树句柄，提供 `release(句柄)` 按原句柄释放。`purpose` 区分 `work`、`inspection` 和 `integration`，`ref` 是要检出的提交或基线。

- 默认 `runner` 为 `orca` 时，提供方默认走 `orca worktree create` 与 `orca worktree rm` 的原生工作树，`workspaceProvider=orca`。
- 其余 headless runner 使用 `git worktree add` 与 `git worktree remove`，`workspaceProvider=git`，检查与集成工作树针对已存在的提交加 `--detach`。
- 配置项 `workspaceProvider` 可选 `git` 或 `orca`，用来覆盖默认选择。
- `codex exec --ephemeral` 与 `--worktree` 互斥，`dsh headless` 没有独立工作树参数。工厂已通过提供方建好工作树，调用这些 runner 时不得再让它们创建。
- 重启后可恢复持久化合并队列，旧进程保留的工作树需按[运行手册](operations.md#持续运行与恢复)核查。工作树不隔离系统权限，人工审批前就可能执行候选代码，详见[检查环境](operations.md#配置与权限)。

## 扩展一个新平台

1. 在 `src/adapters/targets.mjs` 增加一个渲染器，返回 `{ path, content, mode }` 列表，复用现有渲染函数和 `ctx`，不要复制 `workflow.json`。原生插件描述与技能放在 `src/adapters/native.mjs`，并让 `src/install.mjs` 对 `.factory/tools/<平台>` 与平台专属文件做投影。
2. 若新平台需要自己的工作树方式，在 `src/adapters/workspace.mjs` 增加一个 `workspaceProvider` 选项，实现 `acquire` 与 `release`，不要绕开引擎自建目录。
3. 若新平台需要独立调用方式，在 `src/adapters/runners.mjs` 增加 `runner` 分支，传入角色权限与提示；模型回复只当证据，不参与流程控制。
4. 复用共享 `factory` CLI，不要把 `src/` 或 `bin/` 复制进 `dist/<平台>`。
5. 用 `factory build` 生成产物，跑 `npm run check`，再在目标项目用 `--dry-run` 预览安装。
