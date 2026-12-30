# 过程笔记

本目录记录两类内容：决策笔记，说明为什么这样做、放弃了什么、如何验证；临时证据，保存复盘和验收的结果。经验证且可长期复用的事实最终写入 [docs/](../../docs/AGENTS.md)。

## 目录

```text
.agents/notes/
  proposed/<分类>/yyyy-mm-dd-主题.md     已提出、未实施
  implemented/<分类>/yyyy-mm-dd-主题.md  已实施，随实际结果更新事实
  rejected/<分类>/yyyy-mm-dd-主题.md     已否决，仅在能防止误用时保留
  archived/<分类>/yyyy-mm-dd-主题.md     已实施且不再指导后续工作，冻结
  factory/                               factory retro --write 的复盘输出
  acceptance/                            验收记录与截图
```

日期是主题首次提出的日期。分类只用六种：`feature`、`bug-fix`、`simplification`、`architecture`、`process`、`testing`，含义见 [factory-docs](../../skills/factory-docs/SKILL.md#决策笔记)。不建汇总索引，按目录浏览或搜索。

流转前阅读相应规则，分别为[提案](proposed/AGENTS.md)、[已实施](implemented/AGENTS.md)、[已否决](rejected/AGENTS.md)和[已归档](archived/AGENTS.md)。

## 何时写决策笔记

决策理由会影响以后的工作，且代码、测试和现有文档都说明不了时才写。机械改动和局部界面调整不写。同一决策已有笔记时更新它。

## 格式

```markdown
# 笔记：<标题>

状态：proposed | implemented | rejected（一句否决理由）

## 问题
## 方案（proposed）或 决策（implemented）
## 备选方案
## 验收条件与风险（proposed）或 影响与验证（implemented）
```

- 问题一节单独成立，不依赖方案来解释。
- 备选方案必填，写真实考虑过的方案和落选原因。
- 验证写可复核的命令、测试名或评审结论位置，并注明适用范围和缺口。
- 实施后从 `proposed/` 移到 `implemented/`，状态行改为 `implemented`，方案改写为现在时的决策，验收条件并入影响与验证。

## 替代与归档

- 完全替代：新笔记保留旧笔记的独特理由、备选方案、影响和验证缺口，修好入链后删除或归档旧笔记。
- 部分替代：两篇都保留并互相链接，旧笔记中仍成立的事实继续维护。
- 归档只接收已实施的笔记。移动到 `archived/<分类>/` 时，状态行下加一行“归档：yyyy-mm-dd”，之后不再修改。未实施的提案不归档，改为否决或删除。

## 证据目录

`factory/` 和 `acceptance/` 中的内容是证据，不是决策，也不是当前规范。复盘只含聚合计数和固定类别，不含日志正文。证据要进入 `docs/`，须满足 [晋升门槛](#晋升门槛)，并经独立评审和人工确认。评审意见本身不能授权合并。

## 晋升门槛

1. 提供可复现的验证记录，包括评审、检查和看板统计。仅在模拟数据上复现（如 L2 测试夹具）还不足以证明真实项目也有同样表现。
2. 写明适用范围和缺口，去掉时间、密钥、私人路径及原文。
3. 从 `.agents/notes/` 晋升到 `docs/` 时，单独建立带 `--require-human` 的工单。操作员核对证据并批准候选后，仍须通过集成检查才可合入。

## 隐私

所有笔记都不写密钥、令牌、个人信息、原始模型对话、外部知识库正文、日志原文或本机私有路径。截图先脱敏。
