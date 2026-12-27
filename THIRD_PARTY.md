# 第三方技能

源码取自 [zlink-cloudtech/dev-skills](https://github.com/zlink-cloudtech/dev-skills/tree/2b928448aad38405d6f5f2db8a5625f39f7b28c9/skills/zlink-cloudtech)。工厂为每份 SKILL.md 的技能名添加 `factory-` 前缀，并在开头补充使用范围。skill-creator 的初始化步骤改为按模板创建，脚本命令供维护者参考。部分附件规范化了行尾空白。参考资料、脚本和各自的许可证随包保留，安装与构建期间不执行脚本。

| 技能 | 版本 | 许可证 |
| --- | --- | --- |
| [skill-creator](skills/factory-skill-creator/SKILL.md) | 2.5.1 | [Apache-2.0](skills/factory-skill-creator/LICENSE.txt) |
| [mcp-builder](skills/factory-mcp-builder/SKILL.md) | 1.1.4 | [Apache-2.0](skills/factory-mcp-builder/LICENSE.txt) |
| [readme-creator](skills/factory-readme-creator/SKILL.md) | 1.1.4 | [MIT](skills/factory-readme-creator/LICENSE.txt) |

工厂自有代码和 [factory-docs](skills/factory-docs/SKILL.md) 使用 [MIT](LICENSE)。

[factory-spec](skills/factory-spec/SKILL.md) 参考了 agent-plugins（d24c3a4，MIT，Copyright (c) 2026 zlink-cloudtech）的规格起草、澄清与检查思路。工厂独立编写了适配各需求类型、UI 与 UX 以及机器门禁的说明，使用 [MIT](LICENSE)。
