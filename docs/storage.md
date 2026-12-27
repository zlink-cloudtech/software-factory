# 存储参考

<a href="storage.md">简体中文</a> · <a href="storage.en.md">English</a>

存储状态与 Git 严格分离：Git 跟踪代码和历史，工厂状态保存在仓库之外。不要把状态目录放进仓库、提交密钥，也不要把状态库当作 Git 分支或版本控制替代品。

## 状态目录与位置优先级

新安装使用 Node 22.13+ 内置 SQLite，默认数据库路径为 `~/.factory/projects/<uuid>/state.db`；同一项目目录下的 `runs/`、`issues/`、`activity.jsonl` 与之同级。相同 Git common directory 的 Worktree 共享同一个 UUID，另一个 clone 不会误用旧队列。

位置按优先级选择：全局 `--state-dir <绝对路径>` 最高，其次是 `FACTORY_HOME`，再次是主工作树 `.factory/local.json` 的 `storage.path`（支持 `~/`），默认 `~/.factory`。`factory storage status` 查看当前位置。

## 命令

| 命令 | 用途 |
|---|---|
| `factory storage status` | 显示当前状态存储位置和项目登记信息 |
| `factory storage migrate` | 显式复制旧状态并校验后切换，保留原件；迁移前后不能同时运行旧版与新版 |
| `factory storage backup` | 在当前 home 的 `backups/` 创建包含 SQLite 和运行工件的完整快照 |
| `factory storage import-room <目录>` | 导入旧回执目录中的脱敏摘要 |

`factory web --all` 查看本机同一存储根下所有已登记项目；`factory metrics --all --hours 48` 与 `factory retro --all` 分别汇总同根项目的阶段指标和复盘。原生 Orca 群活动单列为群活动记录，不冒充完整工单，token 用量标为未知。

## 兼容与恢复边界

原有 `.factory/state` 继续可读写；迁移通过 `factory storage migrate` 显式复制、校验后再切换，并保留旧目录以便核对。旧版与新版不能同时运行，避免双写。当前只提供本地 SQLite 存储与上述命令，不包含 PostgreSQL、云端存储或自动恢复能力。
