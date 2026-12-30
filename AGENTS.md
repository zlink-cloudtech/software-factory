# Standard Team

本仓库交付 Node.js 软件工厂。使用 `factory help` 查阅命令，改源码后用 `npm run check` 验收。禁止直接编辑 `dist/`、`.factory/tools/` 和自动生成的技能。

工单先用 `factory context` 核对相关产品与技术资料，注明适用范围和缺口。机器人仅在分配的工作树和职责范围内执行，不递归启动流水线。实现、评审和修复分工独立。评审意见仅作证据，由引擎执行门禁。人工确认只能由获授权的操作员完成，机器人不得代签、读取审批凭证、修改工单状态或自身规则。

Orca 各岗位使用不同机器人的固定群会话。每次核对当前工单、轮次、岗位与工作树，只在群内回复，不转派、不修改机器人配置或记忆。排程异常先查[原生群与自动化记录](docs/architecture.md#orca-run)。

本仓库通过 GitHub PR 交付。所有改动走独立分支，禁止直推 main。工单通过本地门禁后仍须提交 PR，待 GitHub 合并并同步基线后才算完成。发布标签只能指向已合入 main 的 PR 合并结果。

过程笔记存放在 `.agents/notes/`，经验证且可长期复用的知识进入 `docs/`。禁止记录密钥、原始模型对话或外部知识库正文。

[架构说明](docs/architecture.md)包含[流水线交接与验收](docs/architecture.md#pipelines)。[运行手册](docs/operations.md)和[用户手册](docs/guide/README.md)暂为占位。改动工厂源码导致行为变化时，在同一工单更新对应文档；文档规范见 [skills/factory-docs/SKILL.md](skills/factory-docs/SKILL.md) 与 [docs/AGENTS.md](docs/AGENTS.md)。
