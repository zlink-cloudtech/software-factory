# 笔记：把生产力交付纳入工厂

状态：implemented

## 问题

复盘会产生可复用的经验。有的适合写入说明，有的需要变成技能或 MCP 服务。如果把这些产物直接安装进当前工作环境，提出改进的工人也能改变后续验收规则。

## 决策

沿用工单和独立审查。协调员先确认复盘建议值得实施，再用显式类型选择交付物。生产力工单在普通源码路径开发，先用离线样例验证。通过集成只代表源码已合入，启用、联网、授予凭证与发布各有独立的授权范围。

参考 DeepSeek Harness 的 [文档分工](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/AGENTS.md) 与 [决策记录规则](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/notes/README.md)。采用四种状态、六种分类和单一事实归属。语言与译本跟随接入项目，避免小项目为每次决策维护翻译元数据。所有岗位按需读取同一个文档技能。

## 备选方案

独立设一套生产力团队会重复调度、重试和合并逻辑。按关键字自动分流容易把“在 README 举一个 MCP 示例”当成服务开发。只把经验留在复盘报告又无法验证复用效果。

## 影响与验证

[演进手册](../../../../docs/evolution.md) 维护当前验收规则。运行 `node --test test/productivity.test.mjs test/shared-skills.test.mjs test/update.test.mjs` 核对交付物、分发与更新保护。结构检查无法证明服务语义或技能触发率，仍需项目测试与独立评审。
