# 笔记：按用途分配原生工作树

状态：implemented

## 问题

实现目录中未跟踪的文件可能让测试在本机通过，提交里却缺少运行所需的文件。并行修改也可能改变基线。评审者需要知道检查针对哪份改动，操作员需要确认哪个运行仍在使用工作树。

## 决策

当前 DSH Web 直接使用开发者选定的干净工作树。[运行服务](../../../../src/core/run.mjs)只允许一个运行占用该工作树，推进前核对主会话、运行版本和现场。[工作树模块](../../../../src/local/workspace.mjs)根据基线提交、分支、暂存区和文件变化计算候选指纹。检查与独立评审必须对应同一指纹。中断后保留现场和占用记录，恢复或关闭需经 DSH 单次授权。关闭释放运行名额，保留文件。

按用途额外检出工作树只适用于重构前的基线。当时的[引擎](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/engine.mjs)为开发、每轮候选检查和串行集成分别申请工作树，以额外的磁盘和时间换取独立检出。[工作树提供方](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/adapters/workspace.mjs)通过 Orca 或 Git 创建工作树，释放时凭原句柄复核身份和清洁状态。删除回执丢失后仅凭路径重试，可能误删已被他人复用的目录。

## 备选方案

复制开发目录会把未跟踪的输入带入检查。反复清理同一工作树可能破坏修复所需的现场。让各岗位自行建树，还会让引擎失去核对分配和释放的统一依据。

## 影响与验证

运行 `node --test test/workspace.test.mjs test/run.test.mjs test/recovery.test.mjs` 核对工作树占用、候选变化和中断恢复。测试使用临时 Git 仓库和模拟宿主。[互斥与隔离的限制](../../../../docs/architecture.md#risks)仍然适用，同一系统账户下的其他进程可以改动文件。
