# 工单存在哪里，怎样备份和迁移

<a href="storage.md">简体中文</a> · <a href="storage.en.md">English</a>

切换工作树后找不到工单，先在目标项目的 Git 根目录运行下面的命令。它会报告当前项目使用哪份存储。请先核对位置，再考虑迁移。

```sh
factory storage status
```

| 结果 | 含义和下一步 |
|---|---|
| `provider` 为 `sqlite`，`id` 和 `dir` 都为 `null` | 尚未登记。新项目首次写入前可以看到这个结果。如果原本有历史，先确认是否换了克隆 |
| `dir` 有值 | 它是这个项目的状态目录。用 `tickets` 核对工单数量，在 `runs/` 下查执行记录 |
| `provider` 为 `files` | 项目沿用旧目录 `.factory/state`，迁移前仍能读写 |
| `migrationRequired` 为真 | 关联工作树有旧状态。先逐项检查 `sources`，按[迁移步骤](#migration)备份 |

## 状态目录与位置优先级

同一 Git 公共目录下的工作树共享项目标识。另一份克隆即使连接同一个远端，也有自己的队列。首次写入或迁移时，工厂把标识和存储根目录写进 Git 公共目录的 `factory-storage.json`，不会提交到仓库。

`home` 是多个项目共用的存储根目录，默认 `~/.factory`。新项目使用 Node.js 22.13+ 内置的 SQLite，默认数据库在 `~/.factory/projects/<uuid>/state.db`。同一目录还会存放 `runs/`、`issues/` 和 `activity.jsonl`。工单正文、审批记录、日志和备份可能包含敏感信息，请保存在本机私有目录。

首次登记前依次采用全局 `--state-dir <absolute-path>`、环境变量 `FACTORY_HOME`、主工作树 `.factory/local.json` 的 `storage.path`，最后才用默认位置。以下是本地配置示例。

~~~json
{"storage":{"provider":"sqlite","path":"~/factory-data"}}
~~~

登记后不指定路径会沿用原位置。提供不同路径时命令会停止，以免把同一项目拆成两个队列。检查参数、环境变量和本机配置，恢复原路径后再查状态。

<a id="migration"></a>

## 从旧目录迁移到 SQLite

**先停止所有写入进程。** 在主工作树操作。迁移会保留旧文件，不要让新旧版本同时写入。

1. **备份原件**。运行 `factory storage backup`，核对返回的备份目录和工单数。备份放在存储根目录的 `backups/` 下。多来源时逐一确认每份备份。尚未初始化的项目没有可备份的状态。
2. **选择一种迁移方式**。只有主工作树有旧状态时，运行 `factory storage migrate`。若报告关联工作树，逐一核对来源、待执行工单和备份，确认可信后使用 `factory storage migrate --include-worktrees`。
3. **核验再恢复运行**。重查 `factory storage status`，确认存储类型、项目标识和目录，使用 `factory status` 对照迁移前的工单。再次备份。重复迁移不会重放工单。

若不同来源的工单或证据编号冲突，或存在活动锁、链接、损坏的事件和迁移期间的文件变化，迁移会中止。保留原件和备份，核对冲突来源。工厂只提供本机存储，没有自动恢复命令。

备份或迁移时，工厂会清理旧版遗留的回收标记，条件是对应的协调器锁已经消失，且回收进程已退出。活动或无法确认归属的锁仍会阻止操作。

<a id="board"></a>

## 查找其他项目和历史群记录

- `factory web` 和 `factory web --all` 从任意目录在[控制台和监控看板](operations.md#web)中汇总已登记项目。依次使用 `--state-dir`、`FACTORY_HOME`、`~/.factory`，忽略启动目录的项目配置和 Git 指针。若项目单独设置了 `storage.path`，请用 `factory --state-dir /absolute/path web` 查看那里的项目。
- 当前工单按项目、平台、仓库和 Issue 编号归并，优先展示调度器关联的候选。已有后续执行的规划、旧拦截、失败和已交付记录归入历史。尚未发布的本地需求单列。切换到历史可查看原记录，队列、原始事件和复盘统计不变。
- 保留原存储即可在删除检出目录后查看历史。旧项目迁移前不会出现在跨项目统计中，可在项目根目录运行 `factory web --current` 查看旧队列。
- `factory metrics --all --hours 48` 和 `factory retro --all` 分别汇总阶段指标和复盘。如何比较相邻时间段见[指标解读](evolution.md#metrics)。
- `factory storage import-room <directory>` 导入旧群回执的脱敏摘要。原生 Orca 群活动单列，不能当作完整工单。缺少时间戳时按修改时间估算日期，耗时和用量仍为未知。
