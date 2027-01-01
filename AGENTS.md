# 软件工厂开发指南

Factory 是装载到宿主的单机开发流程。当前只装配 DSH Web 的一个 Factory 预设。DSH 提供用户操作台、原生子会话与执行能力，Factory 定义流程和验收门禁，CLI 负责装卸、诊断与只读查询。其他宿主以后通过绑定接入。设计以[架构说明](docs/architecture.md)为准。

## 开始工作

下文的终端命令和 PR 操作由具备相应权限的仓库维护会话执行。受委派的 Factory 岗位只使用本岗位获准的工具，项目检查由 DSH 宿主执行。

1. 核对 `git status --short --branch`、任务范围和目标目录的指令。在分配的工作树和独立分支上完成改动，保留已有用户改动。若处于工厂岗位，只执行当前职责，禁止递归启动工作流。
2. 从仓库根目录运行 `node bin/factory.mjs context` 查本地资料入口，再按任务读取对应源码和测试。用 `node bin/factory.mjs help` 核对当前检出的 CLI。记录会影响验收的依据或缺口，能从现有证据确定的事项直接处理。
3. 用最小可复验用例明确预期行为。修复缺陷时优先用定向测试复现，修后重跑同一用例。禁止直接编辑 `dist/`、`.factory/tools/` 和自动生成的技能。

## 按职责找代码

| 改动 | 先看 |
| --- | --- |
| 规格、工具契约、状态推进、候选验收 | [`src/contract.mjs`](src/contract.mjs)、[`src/core/`](src/core/) |
| DSH 装配、岗位提示、澄清、工具权限或子会话 | [`src/dsh/`](src/dsh/)、[`teams/factory.json`](teams/factory.json)、[交付 Skill](src/dsh/skills/factory-delivery/SKILL.md) |
| Git 现场、候选指纹、本地记录、并发与恢复 | [`src/local/`](src/local/) |
| CLI 装卸、诊断和运营查询 | [`bin/factory.mjs`](bin/factory.mjs)、[`src/cli/`](src/cli/) |

宿主调用留在 DSH 绑定层，流程判定由核心规则执行。改岗位交互时对齐提示、结构化契约和运行时门禁。验收以实际检查回执和独立评审为依据，两者须对应同一候选。人工确认由获授权的操作员完成。执行岗位不得代签、读取审批凭证、擅改岗位规则或手工改写运行状态来推进流程。[关键流程与验收](docs/architecture.md#pipelines)

## 验证与交付

- 先运行相关的定向测试，例如 `node --test test/gates.test.mjs`，改源码后运行 `npm run check`。涉及 DSH 预设、原生交互或插件装配时，加跑 `npm run test:dsh`。该测试使用临时项目和脚本模型，无需真实模型额度。[测试入口与覆盖](docs/quality-and-testing.md)
- 排查运行问题时，从原工作树读取 `factory status`、`factory history` 和 `factory metrics`。记录运行 ID、阶段、原因码和实际证据。用独立临时项目复现，保留原会话与工作树现场。恢复或关闭按[用户手册](docs/guide/README.md#recovery)执行。
- 实现、评审和修复独立分工。评审查看实际差异、验收依据与未覆盖项。修复后复验。仓库改动通过 GitHub PR 交付，禁止直推 `main`。本地与必需的远端检查通过后，待 PR 合并并同步基线才算完成。发布标签只能指向已合入 `main` 的 PR 合并结果。
- 行为变化在同一 PR 更新相关说明与现有译本，遵循[文档规则](docs/AGENTS.md)和[文档 Skill](skills/factory-docs/SKILL.md)。过程笔记放在 [`.agents/notes/`](.agents/notes/README.md)，长期可复用的已验证知识写入 `docs/`。禁止记录密钥、原始模型对话或外部知识库正文。
