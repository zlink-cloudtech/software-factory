---
name: factory-spec
description: 软件工厂规格阶段（spec）使用。规划岗位起草可验收需求规格，按需逐步澄清，独立 Inspector 核对，修复岗位只修规格。适用于写规格、澄清需求、核对规格是否可验收的场景。
---

# 工厂规格技能

供规格阶段使用：规划岗位起草（[起草](references/drafter.md)）、按需澄清（[澄清](references/clarifier.md)）、独立检查（[检查](references/checker.md)），并按类型选模板（[类型与模板](references/types.md)）。**四个规格阶段（`spec` 起草、`clarify` 澄清、`spec-fix` 修复、`spec-check` 检查）都只读**：不改文件、不创建 issue、不代答、不登录外部 Issue 跟踪器。修复岗位只返回规格修订的只读 JSON，由引擎写入；`spec-gate` 机器检查合格后引擎才创建 issue（`gh` 默认登记，起草前先脱敏）并进入开发。文档和历史会话不授予写入、联网、发 issue 或派单权限。

## 阶段与权限

- **Inspector 独立检查**：由未参与起草的只读岗位按[检查](references/checker.md)逐项核对，引用规格原文为证据。禁止主观分数、等级或 `PASS`/`FAIL` 判词做门禁；机器的字段、覆盖与摘录检查才是门禁。
- **Fixer 只修规格**：`spec-fix` 按检查缺陷返回只读修订 JSON，不改文件、不改范围外内容；结构不合规时由引擎派发；改后重新由 `spec-check` 独立检查。输出格式以引擎当轮指令给定的唯一 JSON 格式为准，不自造或重复协议；正文按需链接参考文件，不写本机信息。

## 起草

一次性起草，只写 WHAT 与 WHY，不写实现设计（架构、库、算法、接口）。聚焦业务结果，按可独立验收的纵向场景拆分。每条验收条件编号并含预期与验证；子任务与验收条件双向覆盖；优先级、风险范围、知识库事实、假设分开；优先标记最多三处重大未决事项，更多阻塞项建议拆单，不得擅作假设。详见[起草](references/drafter.md)。

## 澄清

按业务对象、用户、交互、多角色、歧义、约束、异常、范围外、无障碍、指标等维度扫描，按影响每一轮只问一个问题，**追问也计入总题数，最多 5 题**；给 2–5 个互斥备选项并允许自定义，未得到答案绝不虚构，答案回填原处保持一致。`feat` 的 UI/UX 状态在起草模板与检查维度中强制出现：`ux.journey`、`ux.recovery`、`ui.applicable`，为 `true` 时覆盖 interaction、loading、empty、error、success、responsive、accessibility，为 `false` 时写明 `ui.reason`。详见[澄清](references/clarifier.md)。

## 检查与类型

独立检查从结构、完整性、准确性三面用原文证据逐条核对验收条件覆盖与可验证性，报告缺陷位置、原文、期望与复验方式；`spec-check` 只输出证据与建议，不因主观发现返工，结构问题由引擎派 `spec-fix`（见[检查](references/checker.md)）。`feat` 用完整模板并强制包含 UI/UX 状态；`bug`、`doc`、`refactor` 用轻量模板与范例（见[类型与模板](references/types.md)）。
