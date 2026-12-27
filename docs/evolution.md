# 复盘与演进

参考 agent-plugins 的 product-knowledge-sync 与 architecture-evolution-check 理念：产品知识随交付同步，架构变化先校验再更新。

## 每周复盘工单

在目标仓库根目录，先 `factory context` 查产品与架构资料：

```sh
factory context "复盘"
factory retro --write
# 审核并提交 .agents/notes/factory/ 新增文件，再执行：
factory add IMP-WEEKLY "每周复盘：减少 held" "依据 retro 聚合计数定范围；只改提示词或文档，不改引擎判定。验证：下周同类 held 下降，改动经独立 review/approve。"
factory run
```

报告只含聚合计数与固定类别，无日志正文；建议须由独立工单实施、评审，不能借复盘直接改规则。`IMP-WEEKLY` 用例中省略 `--kind` 时默认 `software`；需要按工件验收时用下面的 `--kind` 选择 `skill`、`mcp` 或 `readme`。

## 生产力分支与文档交付

技能、MCP 与 README 变更可作为独立工单进入同一流程，用 `--kind` **显式选择**交付类型（省略即 `software`）。类型只改变验收证据和岗位提示，不改变阶段、权限、评审、审批或修复规则，也不放宽保护路径。

```sh
factory add DOC-1 "整理接入文档" "更新 README 的安装与快速开始，保持命令可运行。" --kind readme
factory add MCP-1 "补齐 MCP 对账工具" "新增对账工具，并对接后端接口。" --kind mcp
factory add SKILL-1 "编写发布技能" "编写发布流程技能，含触发与不触发示例。" --kind skill
```

- `skill` 交付 `<名称>/SKILL.md`：与目录同名的 `name`、非空 `description`、正文，并附触发与不触发示例；引用文件需核实存在。
- `mcp` 交付 MCP 服务的工具、资源或注册实现，以及含断言的独立离线测试。测试使用模拟依赖覆盖正常输入、错误和权限边界，**禁止使用真实凭证**，须**可离线运行**。
- `readme` 交付含一级标题和非空正文的 `README.md`，并核对安装、快速开始、链接与实际命令。

静态验收边界由 `src/productivity.mjs` 定义：`acceptance` 给出各类型的交付要求，`inspectDelivery` 只从本次变更的 Git blob 检查文件形态，`deliveryPrompt` 向岗位附加对应手册。工厂在每个 `check` 前执行这项检查，只确认有无规定的文件形态，不证明内容正确，也不替代项目测试。交付由不同岗位分别执行 **review、按需 repair、approve**，并在检查与集成后重跑项目检查；证据不足时评审给 `FAIL`、审批给 `HOLD`。各类岗位在提示词中附加对应手册：`skills/factory-skill-creator/SKILL.md`、`skills/factory-mcp-builder/SKILL.md`、`skills/factory-readme-creator/SKILL.md`，所有岗位同时参照 `skills/factory-docs/SKILL.md`。手册只读参考，不执行附带脚本，不授予额外权限。

## 晋升门槛

1. 证据：有可复现验证记录（评审、检查、看板统计）；L2 夹具不算。
2. 适用：写明范围与缺口，脱敏，无时间、密钥、私人路径或原文。
3. 复核：独立评审 PASS 且审批 MERGE 后才移入 `docs/`，否则留在 `.agents/notes/`。

## 分类与保护

- 产品库更新：需求、行为等知识，随同步工单更新并附说明。
- 架构库更新：模块边界、依赖、分层变化，先做演化检查（影响、兼容性、缺口）再更新；与产品库分开更新。
- 保护规则（`protectedPaths`、降低检查、跳过审批）走独立评审工单和独立审批，Agent 不得自改。
