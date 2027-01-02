# Factory CLI 使用手册

<a href="operations.md">简体中文</a> · <a href="operations.en.md">English</a>

使用 `factory` 装卸 DSH Web 预设、设置岗位模型、检查项目是否可以开始新运行，以及查询本地运行记录。首次安装 CLI 见[快速开始](../README.md#start)。诊断和运行查询请在目标 Git 工作树根目录，以运行 DSH 的操作系统用户执行。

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

<a id="models"></a>

## 配置岗位模型

默认沿用主会话模型。要让各宿主共用一个评审模型，在任意目录执行以下命令。将 `provider-b/model-y` 换成宿主中的供应商和模型标识。方案评审和迭代评审共用 `review`。

```sh
factory help config
factory config set roles.review.model provider-b/model-y
factory config get roles.review.model
factory config show
factory config show --agent dsh --json
```

`factory config show` 显示当前用户在 `~/.software-factory/config.json` 中显式设置的全局值。执行 `factory config unset roles.review.model` 清除全局评审设置。供应商连接和凭证仍由宿主管理。第一个斜杠分隔供应商与模型。模型名可以含斜杠，如 `cloudflare-workers-ai/@cf/openai/gpt-oss-20b`。请使用不含斜杠的供应商标识。

在 DSH Web 打开**插件 → Factory**。每个岗位可以继承全局值、从模型列表指定局部值，或选择**主会话模型**跳过全局值。选回**继承**并保存即可清除局部值。保存只更新 `$DSH_HOME/profiles/web/software-factory.json`。卸载预设会保留这两份配置。

`factory config show --agent dsh` 并列显示全局值、局部值、预计选择和来源。`<session>` 代表当前主会话模型。DSH 在下一次派发时读取设置，同一批并行任务使用同一选择，已启动的任务不受影响。

派发时，DSH 依次检查局部值和全局值。只有确认供应商未注册（`PROVIDER_NOT_FOUND`）或目录中没有该模型（`MODEL_NOT_FOUND`）才降级，最终沿用主会话模型。相同岗位、设置和原因在一次运行中只提示一次。鉴权、限流、网络或执行错误不会触发换模。

遇到 `CONFIG_INVALID`，核对两份配置的权限、格式和岗位名。若 `CONFIG_INVALID` 或 `MODEL_UNAVAILABLE` 阻塞运行，修正配置并核对主会话模型后，按[恢复步骤](guide/README.md#recovery)申请授权。

遇到 `CONFIG_BUSY`，等待当前写入结束后重试。如果写入进程意外退出，确认所有配置写入已停止，再将配置文件旁残留的同名 `.lock` 文件移走备查。

## 检查能否开始新运行

```sh
factory doctor
factory doctor --json
```

`doctor` 同时报告四项结果。用 JSON 时，查看 `checks` 下各项的 `ok` 和失败原因。

| 检查 | 如何读结果 |
| --- | --- |
| `models` | 核对全局和局部配置格式。模型匹配需在线宿主核实 |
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

在 `status` 的 `models` 和 `history` 的 `started` 事件中，按 `attempts` 顺序查看尝试与原因。`resolvedModel` 是派发选择，`actualModel` 是宿主最后确认的请求模型，未确认时为 `null`。`metrics` 按岗位汇总派发次数、已确认的模型使用次数和降级率 `fallbackRate`。连续降级只算一次降级派发。

查询结果的 `ok` 表示这次查询是否成功。运行结果看 `run.stage`。遇到 `blocked` 或 `pendingSince` 有值时，记下运行 ID、版本和原因码，按[处理阻塞或中断](guide/README.md#recovery)继续。

## 查找文档和校验手册

```sh
factory context
factory docs check
```

`context` 在当前目录查找约定的本地文档入口并提示资料缺口。`docs check` 校验正在执行的 Factory 版本自带的中英文手册，检查文件配对、常见 Markdown 结构和本地链接，并报告问题位置。
