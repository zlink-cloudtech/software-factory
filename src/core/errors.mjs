// Only controlled codes and messages cross the CLI, host and ledger boundaries.
const messages = {
  CONFIG_INVALID: '配置文件无效或无法读写，请核对权限、版本、岗位和 provider_name/model_name。',
  CONFIG_BUSY: '配置正在写入，请稍后重试。',
  MODEL_UNAVAILABLE: '宿主无法使用选定的岗位模型，请核对模型设置和主会话。',
  INVALID_INPUT: '参数或参数组合无效。请核对帮助和返回的最新版本。',
  NOT_GIT_ROOT: '请在已有提交的本地 Git 工作树根目录操作。',
  DIRTY: '工作树或暂存区不干净。先由项目维护者处理已有改动。',
  CHECK_MISSING: '请先提交 scripts/check 或 package.json 中的 check、test 脚本。',
  UNSAFE_PATH: '路径不在允许范围，或指向链接、私密文件、受保护的入口。',
  LIMIT: '超出单次任务的文件或内容限制。请缩小需求范围。',
  GIT_FAILURE: '无法可靠读取项目 Git 状态。请检查仓库和本机 Git。',
  DRIFT: '基线、暂存区或工作树变化。请核对现场，勿自动重试。',
  NO_CHANGE: '本阶段没有产生新的候选改动。',
  WRITE_MISMATCH: '实际文件变化与本阶段工具的写入记录不一致。',
  BUSY: '工作树正被占用，请稍后查询状态。',
  ACTIVE: '工作树已保留给未结束的运行，请先查询状态。',
  NOT_FOUND: '没有找到该运行。',
  NOT_OWNER: '请回到原 Factory 主会话继续。',
  STALE: '运行版本已改变，请重新查询状态。',
  TERMINAL: '运行已结束。请检查该次交付记录。',
  BLOCKED: '已阻塞。请检查原因和工作树，不要自动重试。',
  INTERRUPTED: '上次执行未收尾。请检查进程及工作树后决定是否恢复。',
  NOT_RECOVERABLE: '该状态不能重试。请保留改动，核对后请求关闭。',
  AUTH_REQUIRED: '未获得 DSH 对本次操作的单次授权，现场保持不变。',
  BAD_RESULT: '岗位返回内容不符合契约，不能继续。',
  REVIEW_INCOMPLETE: '评审没有读取完整差异或未覆盖全部验收条件。',
  CAPACITY: '宿主没有空闲的子会话名额，请检查运行中的会话。',
  DESIGN_LIMIT: '技术方案修订次数已用尽，请检查方案评审记录。',
  REPAIR_LIMIT: '修复次数已用尽，请人工检查。',
  CLARIFY_LIMIT: '多次澄清后仍无法形成完整计划，请缩小需求。',
  CLARIFY_UNANSWERED: '尚未收到本题的有效答复。问题和草稿已保留。请等待用户明确要求继续后再显示问题。',
  SPEC_REQUIRED: '旧版运行不支持新版派发流程。请在核对现场后申请关闭，保留现有文件。',
  TESTS_FIRST: '项目要求测试先行。请按已确认的计划先写入回归测试，再修改其他文件。',
  CAPABILITY_MISSING: 'DSH 能力不足或当前会话不在本地 workspace-write 模式。',
  HOST_FAILURE: '宿主未完成操作，请检查 DSH 会话和模型状态。',
  CANCELLED: '执行已取消，请核对现场。',
  TIMEOUT: '执行超时，请检查运行环境及残留进程。',
  CLEANUP_FAILED: '宿主未确认资源清理完成，不得继续交付。',
  SANDBOX: '未确认完整的本地沙箱执行，请检查 DSH 配置。',
  CHECK_FAILED: '项目检查未通过。',
  FINDINGS: '评审提出问题或有验收项未满足。',
  STORAGE: '本机记录不可用。请先检查权限和完整性，勿删除锁或覆盖数据。',
  DSH_VERSION: '需要可用的 DSH 0.3.0-rc.3 和该版本支持的 Node.js。',
  PNPM_MISSING: 'DSH 需要可直接执行的 pnpm。请确认安装完整且 PATH 指向有效的启动文件。',
  PROFILE_CONFLICT: 'Web 配置、预设名称或插件链接存在冲突，请检查登记归属。',
  INSTALL_FAILED: 'DSH 插件操作未完成，请用 factory doctor 核对当前登记。',
  DOCS_INVALID: '文档检查未通过。',
  INTERNAL: '操作失败，现场可能尚未收尾，请查看本机状态。'
}

export class FactoryError extends Error {
  constructor(code) {
    super(messages[code] ?? messages.INTERNAL)
    this.code = Object.hasOwn(messages, code) ? code : 'INTERNAL'
  }
}

export function ensure(condition, code = 'INVALID_INPUT') {
  if (!condition) throw new FactoryError(code)
}

export function codeOf(error, fallback = 'INTERNAL') {
  return error instanceof FactoryError ? error.code : fallback
}

export function failure(code) {
  const error = new FactoryError(code)
  return { ok: false, code: error.code, message: error.message }
}

export function abortIfNeeded(signal) {
  if (signal.aborted) throw new FactoryError(signal.reason?.name === 'TimeoutError' ? 'TIMEOUT' : 'CANCELLED')
}
