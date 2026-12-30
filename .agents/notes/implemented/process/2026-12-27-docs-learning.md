# 笔记：按项目确定文档主语言与译文方向

状态：implemented

## 问题

不同项目有不同的读者。要求每个项目都交付中英双语会增加单语团队的维护成本。两份文档都能直接修改事实时，出现冲突又缺少统一的裁决依据。

## 决策

沿用[生产力交付决策](2026-12-27-factory-capabilities.md)中的共享技能和独立审查。按[本仓库的文档规则](../../../../docs/AGENTS.md)，中文主文承载事实，英文译本直接从中文翻译，在同一变更中同步。直接从主文翻译可以避免多次转译累积偏差。

[重构前的语言策略](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/doc-policy.mjs)允许项目在 `.factory/config.json` 的 `docs` 中指定语言列表和主语言，未配置时只写英文。当前[手册检查器](../../../../src/cli/docs.mjs)直接检查随包的中英文手册，不读取旧工单配置。

下表记录对 [DeepSeek Harness 固定版本](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) 的取舍。[复核技能](../../../skills/maintain-docs/SKILL.md)负责后续复核。

| 上游依据 | 采纳方式与取舍 |
|---|---|
| [文档分工](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/AGENTS.md) 与[写作技能](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/SKILL.md) | 在 [factory-docs](../../../../skills/factory-docs/SKILL.md) 中区分教程与参考，按事实归属验证示例和链接。页面预算、模板和站点发布取决于项目已有工具 |
| [决策记录](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/notes/README.md) | [笔记规则](../../README.md)保留四种状态、六种分类与替代检查。已归档的历史记录冻结，临时证据单独保存 |
| [双语约定](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/i18n/README.md) | 上游允许从任一语言起草。本仓库保留译本同步和结构核对，指定中文为唯一主语言 |

## 备选方案

直接采用上游双语同权和逐节一致性记录，会让每个项目承担双语及额外元数据维护。仅靠文字约定难以在合并前发现缺译和结构偏差。本仓库结合结构检查和独立语义评审。

## 影响与验证

运行 `npm run docs:check` 核对手册链接和双语结构。该命令还执行[仓库检查](../../../../scripts/check-repo-docs.mjs)，核对活动笔记的状态与配对。提供 `DOCS_BASE` 基线提交时，还会检查译本是否随主文修改，以及已冻结的归档是否被改动。结构一致无法证明译文准确，仍需核对主文中的条件、例外、术语和失败行为。
