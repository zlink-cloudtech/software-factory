# docs/ 规则

`docs/` 只放经验证、可长期复用的当前事实。写法、归属和笔记规则见 [factory-docs](../skills/factory-docs/SKILL.md)；本文件只记录本目录的取舍。

## 当前文档

| 文件 | 类型 | 负责内容 |
|---|---|---|
| [operations.md](operations.md) | 参考 | 命令、配置、安装与运行行为 |
| [pipelines.md](pipelines.md) | 参考 | 流水线交接契约和里程碑验收 |
| [storage.md](storage.md) | 参考 | 项目标识、状态迁移、备份与统计 |
| [architecture.md](architecture.md) | 参考 | 面向扩展者的模块结构与平台适配 |
| [evolution.md](evolution.md) | 参考 | 复盘流程与知识晋升门槛 |
| [documentation.md](documentation.md) | 参考 | 文档类型、事实归属与引用检查 |
| [specification.md](specification.md) | 参考 | 需求类型、澄清、独立检查和 Issue 创建 |
| [product/index.md](product/index.md) | 参考 | 产品需求与验收边界的示例入口 |

首次接入的上手路径属于根 [README](../README.md)。决策理由属于 [.agents/notes/](../.agents/notes/README.md)，不写进 `docs/`。

## 本目录规则

- 命令与岗位以 `factory help`、`src/contract.mjs` 和 `teams/` 为准，文档链接或引用，不另起清单。
- 改动源码导致行为变化时，在同一工单里更新对应文档并运行 `npm run check`。
- 增加文档前先检查现有页面是否合适。发布前用 `npm pack --dry-run` 核验随包文档。
- 复盘和验收证据留在 `.agents/notes/`，满足 [晋升门槛](evolution.md#晋升门槛) 后才写入本目录。
- 中文是主语言，英文译本从中文主文翻译并在同一工单中同步。命令、路径和标识符保持原样。
