# 笔记：按项目确定文档主语言与译文方向

状态：implemented

## 问题

不同项目有不同的读者。要求每个项目都交付中英双语会增加单语团队的维护成本。两份文档都能直接修改事实时，出现冲突又缺少统一的裁决依据。

## 决策

沿用[生产力交付决策](2026-12-27-factory-capabilities.md)中的共享技能和独立审查。项目在 `.factory/config.json` 的 `docs` 中指定语言列表和主语言，未配置时只写英文。本机覆盖规则见[文档写作规范](../../../../skills/factory-docs/SKILL.md#语言与范围)。主文承载事实，每种附属语言直接从主文翻译，避免多次转译累积偏差。

下表记录对 [DeepSeek Harness 固定版本](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) 的取舍。[复核技能](../../../skills/maintain-docs/SKILL.md)负责后续复核。

| 上游依据 | 采纳方式与取舍 |
|---|---|
| [文档分工](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/AGENTS.md) 与[写作技能](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/SKILL.md) | 在 [factory-docs](../../../../skills/factory-docs/SKILL.md) 中区分教程与参考，按事实归属验证示例和链接。页面预算、模板和站点发布取决于项目已有工具 |
| [决策记录](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/notes/README.md) | [笔记规则](../../README.md)保留四种状态、六种分类与替代检查。已归档的历史记录冻结，临时证据单独保存 |
| [双语约定](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/i18n/README.md) | 上游允许从任一语言起草。工厂保留译本同步和结构核对，采用项目指定的唯一主语言，便于增加其他语言 |

## 备选方案

直接采用上游双语同权和逐节一致性记录，会让每个项目承担双语及额外元数据维护。仅靠文字约定难以在合并前发现缺译和结构偏差。工厂结合工单差异检查和独立语义评审。

## 影响与验证

运行 `node --test test/docs.test.mjs test/doc-policy.test.mjs test/doc-check.test.mjs` 核对归属链接、笔记状态、配置和配对检查。结构一致无法证明译文准确，仍需核对主文中的条件、例外、术语和失败行为。
