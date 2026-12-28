# 在哪里改文档，怎样验证

<a href="documentation.md">简体中文</a> · <a href="documentation.en.md">English</a>

假设工单被拦截时多了一条错误提示。操作员想知道怎样恢复，维护者想知道哪段代码做了判断。把恢复步骤写进[运行手册](operations.md#持续运行与恢复)，把判断过程写进[架构说明](architecture.md#流程核心)。首页只需给第一次遇到问题的读者一个找得到的入口。

## 提交前怎样自查

1. **改已有内容**。按[读者的问题](#本项目的事实归属)找到原文。中文写在 `X.md`，同目录更新 `X.en.md`。两版的命令、参数和代码块保持一致。
2. **新增或移动页面**。先判断[是否需要拆页](#阅读路径与拆页)，再核对[页面清单和入链](#页面清单与入链)。改过标题也要检查旧链接。
3. **在仓库根目录检查**。下面第二条命令适用于基线为远端跟踪分支 `origin/main` 的 Git 分支。换成项目实际的基线提交，才能检查这次修改是否同步了译文。

```sh
factory docs check
factory docs check --base "$(git rev-parse origin/main)"
```

看到 `ok: true` 后，从两种语言的首页各走一次。比如修改“原生群派单”后，确认[指向群操作的链接](operations.md#orca-run)能落到正确章节，读者能区分“群已绑定”和“工单已执行”。结构检查无法判断这两句话是否被误译。

若检查失败，从 `issues` 指出的文件开始。缺页或译文不同步时查[语言配置](operations.md#文档语言)，路径或锚点报错时查[引用规则](#本地引用检查)。需要了解教程与参考的区分时，再看[文档类型与层级](#文档类型与层级)。

## 本项目的事实归属

同一事实只在负责它的页面完整说明。其他页面概述读者何时需要它，并链接到具体章节。核对实现时，按下表查阅相应的代码或配置。

| 要查的问题 | 归属与依据 |
|---|---|
| 新用户怎样提交第一张工单 | 根 [README](../README.md#首次接入) 负责接入，[Codex](codex-guide.md)、[Orca](orca-guide.md) 和 [DSH](dsh-guide.md) 指南分别演示从会话提出需求到跟踪工单的过程 |
| 产品要解决什么问题，怎样界定验收范围 | [产品入口示例](product/index.md#验收边界) 展示目标和边界。实际工单以对应产品库为准 |
| 命令、默认配置和失败恢复如何工作 | [运行手册](operations.md#配置与权限) 解释配置和权限，[恢复说明](operations.md#持续运行与恢复) 处理异常，命令以 [CLI 入口](../bin/factory.mjs) 为准 |
| 如何澄清需求、调度开发和查找运行记录 | [规格工单](specification.md)负责答疑和建单，[三条生产线](pipelines.md)负责交接，[存储手册](storage.md)负责定位和迁移数据 |
| 哪个模块或岗位负责某个阶段 | [架构说明](architecture.md#流程核心) 给出模块关系，[流程契约](../src/contract.mjs) 和[团队模板](../teams/standard.json) 定义阶段、权限与岗位 |
| 怎样验收交付物，哪些复盘结论能进入长期文档 | [交付分支](evolution.md#生产力分支与文档交付) 和[晋升门槛](evolution.md#晋升门槛) 说明复核要求 |
| 哪些指令常驻，写作流程放在哪里 | [根指令](../AGENTS.md) 约束全仓，[文档目录规则](AGENTS.md) 说明局部取舍，[写作技能](../skills/factory-docs/SKILL.md) 维护可复用的工作步骤 |
| 为什么做过这项取舍，原始证据放在哪里 | [决策笔记](../.agents/notes/README.md#何时写决策笔记) 保留理由、备选方案和验证缺口，[证据目录](../.agents/notes/README.md#证据目录) 保存临时记录 |

## 阅读路径与拆页

按[页面层次约定](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/references/structure-hierarchy.md)，上级页面说明直接下级的职责和选择条件。目录索引给每个直接子页一条带用途的链接。调用细节留给最接近实现的页面，包契约随包维护，生成目录从生成源更新。

一个示例能说明某个参数时，就近放在该参数下。读者需要从头完成一项任务，而维护者又要单独查阅大量选项时，把教程和参考拆开，在用到选项的步骤链接相应条目。独立检索、维护周期或验证方式不同也可以成为拆页理由。

## 更新图示

用 draw.io 打开 `docs/images/` 中的 `.drawio` 源文件。给界面加标记时，保留原始截图，在底图上编辑标记。导出同名 PNG，Markdown 只引用导出的 PNG。源文件和导出图一起提交。

例如，修改流程图后，把 `workflow.drawio` 和 `workflow.en.drawio` 分别导出为 `workflow.png` 和 `workflow.en.png`。打开两种语言的[流程说明](architecture.md#流程核心)，按正文宽度检查文字和箭头，再用 `npm pack --dry-run` 核对图片随包发布。

## 页面清单与入链

本仓库在 `docs/.factory-pages.json` 中用仓库相对路径登记根 `README.md` 和 `docs/` 下供人阅读的主文。例如 `"README.md": "tutorial"` 和 `"docs/documentation.md": "reference"`。译文继承主文类型。`AGENTS.md` 和 `.agents/notes/` 不登记。

采用清单的项目必须完整登记现有主文，删除或迁移时同步修改清单和各语言的入链。每页应恰有一个一级标题。教程须有有序列表或多个二级标题。检查器只识别这些结构，步骤是否真的能带读者完成任务仍需独立验证。

根 `README.md`、根 `AGENTS.md`、`docs/README.md`、`docs/index.md`、`docs/AGENTS.md` 及其译文都可作为入口。每份登记的文档和译文须沿导航链接可达。`docs/` 内的目录索引 `README.md` 或 `index.md` 须链接同语言的同目录正文和直接子目录的索引。自链、语言切换、图片、未使用的引用定义和孤立页面之间的循环都不能替代入口。没有清单的项目跳过类型、索引和可达性检查。

## 本地引用检查

[引用检查器](../src/doc-references.mjs) 的 `checkReferences` 离线读取根目录和 `.agents/notes/` 的入口与指令、`docs/` 下的 Markdown、提案、已实施和已否决的笔记及其译文。它不扫描冻结归档和临时证据的出链。以下规则在没有页面清单时也适用。

- 本地目标使用相对于当前文件的链接。核对文件或目录是否存在，拒绝绝对本地路径、仓库越界和路径中的符号链接。引用源码用文件和符号定位。检查器拒绝 `#L12-L20` 这类源码片段和 `app.mjs:12` 这类带行号的链接文字。
- 同页目录用片段链接。跨页可链接标题或显式锚点，例如[原生群操作](operations.md#orca-run)使用 `<a id="orca-run"></a>`。翻译后按目标页的实际标题核对片段，有同语言页面就链接它，缺译时回到主文。语言切换可以直接链接本页其他译文。
- 检查常见行内链接、引用定义、图片及 HTML 链接。用行内代码或围栏隔离示例。外部地址不发起网络请求，非 Markdown 目标的普通片段由其渲染器解释。

本仓当前文件用相对路径，省略行号。项目历史用标签或 PR 编号。外部调研锁定上游完整提交，确保能复现当时的依据。DSH 的组织白名单只适用于它自身的发布环境，外部链接按发布项目的规则独立审查。

[回归测试](../test/doc-references.test.mjs) 覆盖路径、锚点、语言和导航的正反例。复杂 Markdown 的渲染、外部资源的可用性、译文语义与事实归属仍需人工复核。

## 文档类型与层级

DeepSeek Harness（DSH）的[文档标准](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/AGENTS.md)用类型安排读者的阅读顺序，用层级界定页面负责说明的事实。一份教程可以涉及多个模块，具体接口仍由各模块的参考页维护。

| 阅读目的 | 页面类型 | 需要核实的内容 |
|---|---|---|
| 从已知起点完成一项任务 | 教程 `tutorial` | 先给前提与风险，再按依赖顺序操作，说明成功信号和失败后的恢复办法 |
| 查找某个对象的当前约定 | 参考 `reference` | 界定范围，按检索对象组织默认值、边界、例外和副作用。事故复盘也属于参考，时间线用来串联证据 |

层级区分常驻指令、架构总览、子系统语义、包契约、操作指南和历史记录。DSH 另用[模板标识](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/.agents/skills/dsh-doc-writing/references/metadata-links-i18n.md) `kind` 选择特定格式。它根据文件位置、包清单和入口等可核实的信息确定模板。

| DSH 文档 | 选用模板的依据 |
|---|---|
| 包目录与包契约 | 包组索引用 `package-group`。包契约按可安装组合包 `package-bundle`、已登记的库 `package-library` 和服务或插件 `package-reference` 区分 |
| 持久化历史 | 单次变更用 `persistence-change`，相邻版本比较用 `persistence-release`，指定版本的完整历史格式用 `persistence-format` |
| 升级指南 | `upgrade-guide` 针对一次读者可感知的不兼容变化，说明变化和迁移办法 |

这些模板依赖 DSH 的仓库布局和检查工具。本项目的页面清单只登记教程和参考。决策笔记遵循独立的状态和正文格式。
