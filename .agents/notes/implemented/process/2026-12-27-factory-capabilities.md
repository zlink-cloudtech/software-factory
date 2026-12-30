# 笔记：把生产力交付纳入工厂

状态：implemented

## 问题

复盘会产生可复用的经验。有的适合写入说明，有的需要变成技能或 MCP 服务。如果把这些产物直接安装进当前工作环境，提出改进的工人也能改变后续验收规则。

## 决策

本仓库在源码中维护技能，先用离线样例验证改动，再交给独立评审者核对。合入源码不授予启用、联网、使用凭证或发布的权限。文档维护者共用 [factory-docs](../../../../skills/factory-docs/SKILL.md)，避免在多处维护同一事实。文档归属、决策记录和译文方向见[文档学习决策](2026-12-27-docs-learning.md)。

重构前的基线中，协调员筛选复盘建议并指定交付物类型，工厂按类型执行[专项验收](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/productivity.mjs)。当前 npm 包提供一个 [DSH Web 预设](../../../../docs/architecture.md#components)，不分发仓库维护技能。

## 备选方案

独立设一套生产力团队会重复调度、重试和合并逻辑。按关键字自动分流容易把“在 README 举一个 MCP 示例”当成服务开发。只把经验留在复盘报告又无法验证复用效果。

## 影响与验证

运行 `npm run build`，由[打包检查](../../../../scripts/verify-package.mjs)核对发布清单和预设。运行 `node --test test/gates.test.mjs` 核对修复后必须重新检查并独立复审。结构检查无法证明服务语义或技能触发率，仍需项目测试与独立评审。
