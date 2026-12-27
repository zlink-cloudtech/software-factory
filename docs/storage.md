# 存储参考

<a href="storage.md">简体中文</a> · <a href="storage.en.md">English</a>

Git 跟踪项目代码和经过审查的文档。工单正文、审批回执、日志和备份都可能包含敏感材料，请把它们保存在本机私有目录，避免提交。

## 状态目录与位置优先级

新安装使用 Node 22.13+ 内置 SQLite，默认数据库路径为 `~/.factory/projects/<uuid>/state.db`；同一项目目录下的 `runs/`、`issues/`、`activity.jsonl` 与之同级。相同 Git common directory 的 Worktree 共享同一个 UUID，另一个 clone 不会误用旧队列。

位置按优先级选择：全局 `--state-dir <absolute-path>` 最高，其次是 `FACTORY_HOME`，再次是主工作树 `.factory/local.json` 的 `storage.path`（支持 `~/`），默认 `~/.factory`。`factory storage status` 查看当前位置。

例如首次登记前可在主工作树的本地配置中设置以下内容。

~~~json
{"storage":{"provider":"sqlite","path":"~/factory-data"}}
~~~

首次写入或迁移会将 UUID 和目录写入 Git 公共目录的 `factory-storage.json`，不会进入提交。登记后省略路径仍沿用该位置，提供不同路径会中止，避免误建第二个队列。已登记的历史可在删除检出目录后通过原存储根的 `--all` 查询。请保留存储根及其备份。

## 命令

| 命令 | 用途 |
|---|---|
| `factory storage status` | 显示当前状态存储位置和项目登记信息 |
| `factory storage migrate` | 显式复制旧状态并校验后切换，保留原件；迁移前后不能同时运行旧版与新版 |
| `factory storage backup` | 在当前 home 的 `backups/` 创建包含 SQLite 和运行工件的完整快照 |
| `factory storage import-room <directory>` | 导入旧回执目录中的脱敏摘要 |

`factory web --all` 查看本机同一存储根下所有已登记项目；`factory metrics --all --hours 48` 与 `factory retro --all` 分别汇总同根项目的阶段指标和复盘。原生 Orca 群活动单列为群活动记录，不冒充完整工单，token 用量标为未知。

`factory metrics --days 30` 比较最近 30 天与之前 30 天。只汇总已上报的计数，按样本计算各阶段的 P95 耗时。旧群回执缺少时间戳时采用文件修改时间估算日期，耗时仍为未知。

## 兼容与恢复边界

迁移前停止所有写入者，在主仓库运行 `factory storage backup`。核对 `factory storage status` 后运行 `factory storage migrate`，再备份一次。发现关联工作树有旧状态时会停止自动登记。先检查所有来源和待执行工单，逐一确认可信并完成备份，再执行 `factory storage migrate --include-worktrees`。不同来源的工单或证据 ID 冲突时会中止，请先核对原件。迁移遇到活动锁、链接、损坏的事件或源文件变化就会中止。重复迁移不会重放工单。未迁移的旧项目不进入跨项目统计。

原有 `.factory/state` 继续可读写；迁移通过 `factory storage migrate` 显式复制、校验后再切换，并保留旧目录以便核对。旧版与新版不能同时运行，避免双写。当前只提供本地 SQLite 存储与上述命令，不包含 PostgreSQL、云端存储或自动恢复能力。
