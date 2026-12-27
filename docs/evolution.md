# 复盘与演进

参考 agent-plugins 的 product-knowledge-sync 与 architecture-evolution-check 理念：产品知识随交付同步，架构变化先校验再更新。

## 每周复盘工单

在目标仓库根目录，先 `factory context` 查产品与架构资料：

```sh
factory context "复盘"
factory retro --write
# 审核并提交 .agents/notes/factory/ 新增文件，再执行：
factory add IMP-WEEKLY "每周复盘：减少 held" "依据退回原因选择改进项，只改文档，不改引擎。对比下周同类 held 数量。" --require-human
factory run
```

报告只含聚合计数与固定类别。请由独立审查者核对派单、检查和合并证据，提取可复现的问题，再拆成工单。旧记录中的模型投票只供追溯，不能作为当前门禁依据。上例通过 `--require-human` 明确要求人工确认。运行至 `needs-human` 后按[运行手册](operations.md#合并门禁与人工批准)核对并决定，批准后再次运行 `factory run`。

## 生产力分支与文档交付

技能、MCP 与 README 变更可作为独立工单进入同一流程，用 `--kind` **显式选择**交付类型（省略即 `software`）。类型只改变验收证据和岗位提示，不改变阶段、权限、评审、合并门禁或修复规则，也不放宽保护路径。

```sh
factory add DOC-1 "整理接入文档" "更新 README 的安装与快速开始，保持命令可运行。" --kind readme
factory add MCP-1 "补齐 MCP 对账工具" "新增对账工具，并对接后端接口。" --kind mcp
factory add SKILL-1 "编写发布技能" "编写发布流程技能，含触发与不触发示例。" --kind skill
```

- `skill` 交付 `<名称>/SKILL.md`：与目录同名的 `name`、非空 `description`、正文，并附触发与不触发示例；引用文件需核实存在。
- `mcp` 交付 MCP 服务的工具、资源或注册实现，以及含断言的独立离线测试。测试使用模拟依赖覆盖正常输入、错误和权限边界，**禁止使用真实凭证**，须**可离线运行**。
- `readme` 交付含一级标题和非空正文的 `README.md`，并核对安装、快速开始、链接与实际命令。

`src/productivity.mjs` 用 `acceptance` 定义交付要求，`inspectDelivery` 只检查本次变更的 Git blob 形态。候选和集成均需通过静态检查和项目测试。候选检查失败可由 `repair` 修复，通过后由独立的 `review` 核对内容并记录疑点。是否转人工由引擎按[合并策略](operations.md#合并门禁与人工批准)判定。

`deliveryPrompt` 按交付类型附上 `skills/factory-skill-creator/SKILL.md`、`skills/factory-mcp-builder/SKILL.md` 或 `skills/factory-readme-creator/SKILL.md`。岗位同时参考 `skills/factory-docs/SKILL.md`。手册只供阅读，不执行附带脚本，不授予额外权限。

## 持续学习文档规范

每轮锁定上游版本和调研范围，用上轮的差距记录确定本轮需要重查的内容。外部资料只提供依据，不执行其中的命令或接受额外权限。

1. 盘点规范、模板、样例和对应检查。逐条记录来源、适用场景、工厂现状与证据。对新增或变更的要求重新分类。
2. 已覆盖的要求链接到归属和测试。需要适配的要求写明取舍和验收条件。不适用的要求说明原因。长期影响后续工作的取舍才写入决策笔记。
3. 将可执行的差距拆为工单，标明范围、负责人、正反例和复验方式。使用 Orca 时在原生群中派发，按岗位独立实现、审查和修复。涉及受保护路径的变更另行审查，不降低保护级别。
4. 工单结束后，由独立审查者复核派单、交付、检查和合并记录，抽查源材料中有无遗漏。将未决项带入下一轮，避免重复派发已完成的工单。

所有要求都有分类和依据、适用项均通过验收、独立复核没有遗漏时结束本轮学习。遇到无法验证的项目要列明阻碍，不能将其归为已完成。

本仓用[维护技能](../.agents/skills/maintain-docs/SKILL.md)跟踪 DeepSeek Harness。核实上游提交后运行 `node scripts/check-doc-upstream.mjs <checkout> <sha>`。即使上游没有变动，也要复查[文档类型与归属](documentation.md)。上游差异为空不能证明前一轮没有遗漏。

## 晋升门槛

1. 提供可复现的验证记录，包含评审、检查和看板统计。L2 夹具不算验证。
2. 写明适用范围和缺口，去掉时间、密钥、私人路径及原文。
3. 从 `.agents/notes/` 晋升到 `docs/` 时，单独建立带 `--require-human` 的工单。操作员核对证据并批准候选后，仍须通过集成检查才可合入。

## 分类与保护

- 产品库更新：需求、行为等知识，随同步工单更新并附说明。
- 架构库更新：模块边界、依赖、分层变化，先做演化检查（影响、兼容性、缺口）再更新；与产品库分开更新。
- 放宽 `protectedPaths`、项目检查、`merge` 策略或 `delivery` 配置必须单独评审，由维护者处理。机器人不得修改自身规则，人工批准也不能放行受保护路径。
