# docs/ 规则

`docs/` 只放经验证、可长期复用的当前事实。写法、归属和笔记规则见 [factory-docs](../skills/factory-docs/SKILL.md)；本文件只记录本目录的取舍。

## 当前文档

| 文件 | 类型 | 负责内容 |
|---|---|---|
| [architecture.md](architecture.md) | 参考 | 总体架构、关键流程、数据模型、接口设计、风险与措施 |
| [quality-and-testing.md](quality-and-testing.md) | 参考 | 质量目标、测试设计、现有验证依据与覆盖缺口 |
| [operations.md](operations.md) | 参考 | Factory CLI 装卸、诊断和查询 |
| [guide/README.md](guide/README.md) | 教程 | 发起运行、跟进进度、复核结果和处理中断 |

首次接入的上手路径属于根 [README](../README.md)。决策理由属于 [.agents/notes/](../.agents/notes/README.md)，不写进 `docs/`。

## 本目录规则

- 命令与岗位以 `factory help`、`src/contract.mjs` 和 `teams/` 为准，文档链接或引用，不另起清单。
- 改动源码导致行为变化时，在同一工单里更新对应文档并运行 `npm run check`。
- 增加文档前先检查现有页面是否合适。发布前用 `npm pack --dry-run` 核验随包文档。
- 复盘和验收证据留在 `.agents/notes/`，满足 [晋升门槛](../.agents/notes/README.md#晋升门槛) 后才写入本目录。
- 中文是主语言，英文译本从中文主文翻译并在同一工单中同步。命令、路径和标识符保持原样。
