# 类型与模板

按需求类型选择模板：`feat`（重点）用完整模板；`bug`、`doc`、`refactor` 用轻量模板与范例。各模板共用目标、范围、非目标与验收条件；完整字段以 `factory spec template <type>` 为准。

## 入口选择

- `feat`、`doc` 默认产品入口（Planner(spec)），`bug`、`refactor` 默认技术入口（Tech Planner(tech)）。
- 可用 `factory add ... --entry product|technical` 显式选择；`feat` 必须产品优先。
- 入口岗一次起草并持续澄清；技术入口也负责所接工单的起草与澄清。独立的 tech 阶段只生成 `tasks`，不改写上游内容。

## feat 完整模板（产品入口）

背景与问题 → 角色与场景（独立可验收，含优先级）→ 验收条件（`AC1`、`AC2`…，含预期与验证）→ 风险范围 → 知识库事实与假设 → 待澄清。`feat` 必含 `ux.journey`、`ux.recovery`、`ui.applicable`（`true` 时含 interaction、loading、empty、error、success、responsive、accessibility；`false` 时含 `ui.reason`）。详见[起草](drafter.md)。

## bug 轻量模板（技术入口）

现象与复现、期望与当前对比、影响范围、验收条件、不在范围。范例：筛选含空格时列表为空；复现输入“张 三”期望命中“张三”；AC1 含空格查询匹配去空白后的姓名（添加用例并运行）；不改导出逻辑。

## doc 轻量模板（产品入口）

读者与目的、页面与归属、事实依据、验收条件、不在范围。范例：让新用户找到安装命令，页面为 README「首次接入」并链接运行手册；AC1 安装命令与真实命令一致（对照 `factory help`），AC2 链接目标存在（运行文档链接检查）。

## refactor 轻量模板（技术入口）

目标结构、不变的约束、范围与顺序、验收条件、风险与回退。范例：抽取重复的路径规范化逻辑，校验顺序与错误文案不变；AC1 既有测试保持通过（运行项目测试），AC2 无重复实现（旧函数名仅一处定义）。
