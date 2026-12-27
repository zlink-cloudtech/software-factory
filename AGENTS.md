# Standard Team

本仓库交付 Node.js 软件工厂。使用 `factory help` 查阅命令，改源码后用 `npm run check` 验收。禁止直接编辑 `dist/`、`.factory/tools/` 和自动生成的技能。

工单先用 `factory context` 核对相关产品与技术资料，注明适用范围和缺口。只有明确派发的协调员可操作队列。工作者仅在分配的工作树和职责范围内执行，不递归启动流水线。开发、评审、修复与审批由不同岗位负责，禁止自审自批。

Orca 各岗位使用不同机器人的固定群会话。每次核对当前工单、轮次、岗位与工作树，只在群内回复，不转派、不修改机器人配置或记忆。排程异常先查[原生群与自动化记录](docs/operations.md#orca-run)。

过程笔记存放在 `.agents/notes/`，经验证且可长期复用的知识进入 `docs/`。禁止记录密钥、原始模型对话或外部知识库正文。

文档归属、命令与边界分别见 [产品入口](docs/product/index.md)、[运行手册](docs/operations.md)、[架构说明](docs/architecture.md) 与 [复盘与演进](docs/evolution.md)。改动工厂源码导致行为变化时，在同一工单更新对应文档；文档规范见 [skills/factory-docs/SKILL.md](skills/factory-docs/SKILL.md) 与 [docs/AGENTS.md](docs/AGENTS.md)。
