# Factory CLI 使用手册

<a href="operations.md">简体中文</a> · <a href="operations.en.md">English</a>

使用 `factory` 装卸 DSH Web 预设、检查项目是否可以开始新运行，以及查询本地运行记录。首次安装 CLI 见[快速开始](../README.md#start)。诊断和运行查询请在目标 Git 工作树根目录，以运行 DSH 的操作系统用户执行。

```sh
factory --version
factory help
factory help install
```

用 `factory help <command>` 查看完整参数，也可以用 `factory install --help` 或 `factory help docs check`。对支持 JSON 的命令，`factory --json status` 和 `factory status --json` 等效。命令成功时退出码为 `0`，参数无效、执行失败或诊断未通过时为 `1`。

<a id="profile"></a>

## 预演、安装和卸载预设

安装和卸载使用启动 Web 时所用的 `DSH_HOME`，默认是 `~/.dsh`。

```sh
factory install dsh --dry-run --json
factory install dsh
```

预演中的 `installed` 表示当前安装状态，`wouldChange` 表示实际执行是否需要修改登记。实际执行后，`changed: true` 表示本次完成了变更，请重启 Web。预设从安装位置加载插件，请保留该位置。

遇到 `DSH_VERSION` 或 `PNPM_MISSING`，核对 `PATH` 中的 DSH 版本和 pnpm 是否可直接执行。遇到 `PROFILE_CONFLICT`，核对目标 DSH Web 配置中的同名预设、插件登记和已有包链接。

移走 Factory 安装目录之前，先用该安装中的 `factory` 卸载预设。执行变更后重启 Web。

```sh
factory uninstall dsh --dry-run
factory uninstall dsh
```

卸载移除本包的 Web 登记和链接。项目文件、运行记录和其他插件仍可使用。

## 检查能否开始新运行

```sh
factory doctor
factory doctor --json
```

`doctor` 同时报告三项结果。用 JSON 时，查看 `checks` 下各项的 `ok` 和失败原因。

| 检查 | 如何读结果 |
| --- | --- |
| `dsh` | 核对版本和预设安装状态。预设尚未登记时，即使项目和记录检查通过，命令也会以 `1` 退出 |
| `project` | 核对工作树及基线，显示 Factory 选定的检查命令。出现 `NOT_GIT_ROOT`、`DIRTY` 或 `CHECK_MISSING` 时，分别核对当前目录、已有改动和[项目检查入口](architecture.md#interfaces) |
| `storage` | 检查本地记录。若报告 `ACTIVE`，当前工作树已有未完成运行，用 `factory status --json` 查看运行详情 |

索引条目带有 `assume-unchanged` 或 `skip-worktree` 标记时，即使 `git status` 显示工作树干净，项目检查也会报告 `DIRTY`。稀疏检出也可能设置 `skip-worktree`。

<a id="observe"></a>

## 查看运行、事件和指标

```sh
factory status --json
factory history --json
factory metrics
```

- **最近一次运行。** `status` 的 `run.id`、`revision`、`stage` 和 `reason` 用于定位记录。没有运行记录时，`run` 为 `null`。有记录时，`matches: false` 表示当前现场有变化或无法核对。要确认当前改动已通过验收，核对 `run.stage` 为 `ready` 且 `matches` 为 `true`。
- **某次运行的经过。** `history` 按时间顺序返回最近 100 条匹配的阶段事件。用 `factory history <run-id> --json` 按运行筛选。对照 `stage` 和 `nextStage` 查看阶段变化，结合 `kind`、`exitCode` 和 `reason` 定位停在哪一步。
- **工作树的累计情况。** `metrics` 汇总运行状态、修复次数、已记录的检查失败和阶段耗时。加 `--json` 可查看具体字段。`pending` 统计已记录阶段开始、尚未收尾的运行。`checkFailures` 统计历史中已记录的非零检查退出码，因此最终 `ready` 的运行也可能贡献检查失败计数。

查询结果的 `ok` 表示这次查询是否成功。运行结果看 `run.stage`。遇到 `blocked` 或 `pendingSince` 有值时，记下运行 ID、版本和原因码，按[处理阻塞或中断](guide/README.md#recovery)继续。

## 查找文档和校验手册

```sh
factory context
factory docs check
```

`context` 在当前目录查找约定的本地文档入口并提示资料缺口。`docs check` 校验正在执行的 Factory 版本自带的中英文手册，检查文件配对、常见 Markdown 结构和本地链接，并报告问题位置。
