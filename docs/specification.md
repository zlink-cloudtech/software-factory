# 规格工单操作参考

> 启用 `pipelines` 后，`factory run` 在发布 Issue 后停止。人工就绪、开发与交付请按[三条生产线](pipelines.md)操作。下文的单队列流程适用于未启用此配置的项目。

<a href="specification.md">简体中文</a> · <a href="specification.en.md">English</a>

规格流程把需求变成可核对、可接受的工单；运行入口见[运行手册](operations.md#构建与安装)，文档规则见[文档类型、归属与引用](documentation.md)。

## 命令与配置

| 命令或配置 | 用途 |
|---|---|
| `factory add ID "Title" "Details" --type feat\|bug\|doc\|refactor [--entry product\|technical]` | 登记工单、需求类型与入口；`--type` 与 `--kind` 独立，软件工单默认 `feat`，`skill`/`mcp`/`readme` 等其他交付默认 `doc` |
| `factory spec template feat` | 查看 `feat` 规格模板；`bug`、`doc`、`refactor` 各有对应模板 |
| `maxSpecRepairs` | `.factory/config.json` 中规格修复轮次上限，默认 `2`，允许 `0` 到 `8` |
| `factory spec show ID` | 查看规格状态、`pending` 首题、`remaining` 其余题目与 `questionId` |

`.factory/config.json` 的 `issues.provider` 默认是 `gh`（只支持 github.com）；`glab` 只支持 gitlab.com；`none` 仅禁用 Issue 同步，仍可本地完成规格与开发。旧本地项目升级后须显式设置 `none` 才能离线运行。

## 规格流程

团队在原有六岗基础上增加独立技术岗 `tech`（Tech Planner），产品岗 `spec` 兼容 Planner 原名，形成七岗团队；这些需求岗位都只读。入口由 `--entry product|technical` 选择：`feat`、`doc` 默认 `product`，`bug`、`refactor` 默认 `technical`；`feat` 必须产品优先。产品入口从用户痛点、价值、体验、产品知识库出发；技术债可直接走技术入口。

只约束交接结果、权限和门禁，不限定推理方法。`factory run` 等待依赖，在原生工作树执行。入口岗（产品岗 `spec` 或技术岗 `tech`）负责一次起草与持续澄清，起草 **WHAT / WHY** 而非 **HOW**；按类型重点核对：`feat` 覆盖目标用户、动机、场景、优先级、约束、假设、指标、UX 旅程与恢复，以及 `ui.applicable=true` 时的交互、加载、空态、错误、成功和响应式/无障碍状态，无界面必须说明 `ui.reason`；`bug` 描述实际与预期差异；`doc` 说明受众与交付物；`refactor` 给出不变量与回归范围。澄清后独立 `tech` 阶段只返回 tasks 并映射到验收，不改写上游目标和验收。

引擎按字段跟踪明确标出的未决问题。操作员答复后，相应字段必须更新，修复岗不能覆盖该字段。机器只能核对字段是否变化，答复含义是否准确仍需结合 `factory spec show ID` 中的问答和规格判断。

### 执行步骤

1. 入口岗的 `spec` 阶段只起草一次规格，输出 **WHAT / WHY**（非 **HOW**）。
2. 入口岗的 `clarify` 阶段每轮一次提出至多 5 题，无需凑满；需要回答时状态为 `needs-clarification` 并释放工位。操作员执行 `factory spec show ID` 查看 `pending` 首题与 `remaining` 其余题目，再用 `factory spec answer ID <questionId> "Answer"` 顺序答复；全部答完后自动重新入队并再次扫描，直到无新问题，不设总题数和轮数上限。已存草案与问答保留，不自动猜测；`--watch` 会续跑。
3. 澄清后独立 `tech` 阶段只返回 tasks 与验收的映射，不改写上游目标与验收。
4. 结构不符合时，由独立 Fixer 岗位 `spec-fix` 修正规格并触发重检；每次尝试最多修复 `maxSpecRepairs` 轮（默认 2，允许 0 到 8）。
5. 结构合规后，Inspector 岗位 `spec-check` 逐条 AC 提供可核对的原文摘录与发现；证据不合规转 `held`，由操作员执行 `factory retry ID` 重新收集证据。修复岗不能替审查岗补证。主观建议只记录，不驱动流转。
6. 最后机器闸门 `spec-gate` 验证结构、覆盖、证据和问题记录，通过后才创建 Issue 并进入 build。模型判词不授权，各需求岗位与闸门均不登录外部 Issue 跟踪器、不代答、不引入额外人工门禁；项目知识沉淀与验证成果仍归入项目文档，任何岗位都禁止自动改写自身规则。
7. 原有门禁检查与建单流程保持不变；任何规格失败或证据不合规都不进入开发。

规格检查通过后，引擎在首次 build 前自动为每条工单创建一个 Issue。发布前由引擎核对 `origin` 与本机工具授权；发往目标仓库的规格内容限于 `goal`、`scope`、`nonGoals`、`tasks`、`acceptance` 五个字段，请在起草前脱敏，引擎会拒绝疑似凭证和私人路径。行内 npm 作用域包名和固定临时目录占位符（如 `/tmp/<missing-dir>`）可用作示例。不要填入实际路径。`gh` 只支持 github.com，`glab` 只支持 gitlab.com，`none` 只禁用 Issue 同步；Issue 发布失败不进入开发，保留证据后用 `factory retry ID` 重试。

### 交付与重试

用 `"issues":{"provider":"none"}` 关闭建单，或用 `"issues":{"provider":"glab"}` 选择 GitLab。核对 `.factory/config.json` 和 `.factory/local.json`，本地设置会覆盖项目设置。引擎还会发送工单标识、类型和摘要，不发送原始对话与审查记录。

重试沿用原工单标识。通过本地回执与远端标记防止常规重复创建。创建超时时先查目标仓库再重试。仍查不到匹配项时，须由操作员确认远端确实未创建，才可移走 `.factory/state/issues/<ID>.json` 中的待确认回执。规格改变时另建工单。独立克隆之间没有共享锁。

## 示例与只读检查

电商“批量修改购物车数量并即时估算运费”的 `feat` 场景：用户想一次调整多个 SKU 并看到实时运费；AC 包含弱网加载、网络失败可重试、空购物车提示、提交成功、窄屏可用；失败时旧数量保留并出现错误提示。

以下只读命令核对当前规格与配置，不改工单：

```sh
factory spec show T-1
node -e "const fs=require('fs');const p='.factory/config.json';const local='.factory/local.json';const cfg=fs.existsSync(local)?{...JSON.parse(fs.readFileSync(p,'utf8')),...JSON.parse(fs.readFileSync(local,'utf8'))}:JSON.parse(fs.readFileSync(p,'utf8'));console.log(cfg.issues)"
```

反例：把实现方案（HOW）写进规格、未核对发布内容就联网建 issue、或为 `ui.applicable=false` 的纯后端需求不写 `ui.reason`。
