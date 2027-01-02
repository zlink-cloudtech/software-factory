# 软件工厂（Software Factory）

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a>

[![CI](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zlink-cloudtech/software-factory/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@zlink-cloudtech/software-factory)](https://www.npmjs.com/package/@zlink-cloudtech/software-factory)
[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**在 DeepSeek Harness（DSH）Web 中提出需求，拿到一份留在本地 Git 工作树、经过项目检查和独立评审的改动。**

软件工厂是装入 DSH Web 的一套开发流程，入口是 **Factory** 预设。比如，你可以在项目会话里说“修复按日期筛选订单时漏掉结束日晚间订单的问题，并补上边界测试”。Factory 会先与你确认预期行为，再制定方案、修改代码，并用项目已有的检查和独立评审验证结果。

[一次改动如何完成](#example) · [快速开始](#start) · [文档](#docs)

<a id="example"></a>

## 一次改动如何完成

1. **确认需求。** 你描述目标和验收条件，Factory 提出澄清问题并整理需求规格。你在 DSH Web 中核对并确认。
2. **实现并验证。** Factory 制定技术方案，由独立会话评审后安排实现任务，运行项目检查，并由另一个评审会话逐项核对验收条件。
3. **复核并提交。** 项目检查和独立评审都通过且对应同一份改动时，Factory 报告 `ready`。你可以查看本地差异、检查结果和评审依据，再按项目流程提交。

<a id="result"></a>

结果留在启动会话时选定的 Git 工作树。Factory 遇到阻塞时会保留已有改动，并记录停在哪一步以及原因。查看状态和处理阻塞的方法见[用户手册](docs/guide/README.md)。

<a id="start"></a>

## 快速开始

准备 Git、npm、可直接执行的 pnpm，以及符合 `^24.22.3 || >=26.13.1` 的 Node.js。安装受支持的 DSH 版本和 Factory，然后预演并登记预设。

```sh
npm install -g @deepseek-ai/dsh@0.3.0-rc.3 @zlink-cloudtech/software-factory
factory install dsh --dry-run
factory install dsh
```

安装与启动 Web 时使用同一个 `DSH_HOME`。如果 Web 已在运行，登记预设后重启它。配置一个支持工具调用的模型。在可信的本地 Git 项目中准备好依赖和项目检查命令，使用已有基线提交的干净工作树，然后在项目根目录执行。

```sh
factory doctor && dsh web
```

在 Web 中为该项目新建会话，选择 **Factory** 预设和 `workspace-write` 权限，描述一次小改动及预期结果。[用临时仓库试跑](docs/guide/README.md#demo)

<a id="docs"></a>

## 文档

- [用户手册](docs/guide/README.md)介绍如何提出需求、跟进进度并复核结果。
- [Factory CLI 使用手册](docs/operations.md)介绍预设装卸、岗位模型配置、诊断和查询。
- [架构说明](docs/architecture.md)解释 DSH 和 Factory 各自负责什么，以及检查与评审如何对应本地改动。
- [质量与测试](docs/quality-and-testing.md)列出可重复的验证方法和当前覆盖范围。

## 许可

本项目采用 [MIT 许可证](LICENSE)。
