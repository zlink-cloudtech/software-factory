// Shared by distribution renderers and the runtime. Only these roles call a model.
export const ROLES = Object.freeze(['spec', 'build', 'review', 'repair', 'approve'])

export function permissionFor(role) {
  return role === 'build' || role === 'repair' ? 'workspace-write' : 'read-only'
}

// Stage ids follow engine.mjs. "next" explains routing, including manual actions;
// it is not an instruction to a worker to invoke another agent.
export const WORKFLOW = Object.freeze([
  { id: 'queued', role: null, output: '工单 ID、标题、正文和已入队的依赖。', next: '依赖全部 merged 且有空闲工位时进入 start，否则等待。' },
  { id: 'start', role: null, output: '串行核对干净的基线分支，记录基线提交并创建独立工作树。', next: '就绪后进入 spec，基线不合要求则 held。' },
  { id: 'spec', role: 'spec', output: '给出需求边界、可逐项核验的验收条件、依据及缺口、预期结果和验证步骤。', next: '将规格交给 build。' },
  { id: 'build', role: 'build', output: '在获派工作树实现需求、补充测试，列出变更文件、验收条件对应的自测命令、结果与局限。', next: '引擎检查变更范围并提交，再进入 check。触发保护规则则 held。' },
  { id: 'check', role: null, output: '在全新工作树检出候选提交，记录检查命令、提交、退出状态与输出。', next: '通过则 review，未通过且仍有修复额度则 repair，额度耗尽则 held。' },
  { id: 'review', role: 'review', output: '独立对照规格和候选差异，逐项列出文件位置、复核命令、实际与预期结果。缺陷需附复现步骤和风险，末行裁定 PASS 或 FAIL。', next: 'PASS 进入 approve，FAIL 且仍有修复额度则 repair，额度耗尽则 held。' },
  { id: 'repair', role: 'repair', output: '依据失败检查或独立评审证据修复缺陷，说明复现方法、修改位置、回归命令、结果和未解决项。', next: '引擎重新检查变更范围并提交，回到 check。触发保护规则则 held。' },
  { id: 'approve', role: 'approve', output: '独立核对规格、候选提交、检查记录与评审结论，列明通过依据、未闭环风险与证据缺口，末行裁定 MERGE 或 HOLD。', next: 'MERGE 进入串行 integrate，HOLD 转 held。' },
  { id: 'integrate', role: null, output: '基于最新干净基线在临时工作树合并候选，再次检查变更范围。', next: '通过后进入 integration-check，基线历史被改写、合并冲突或触发保护规则则 held。' },
  { id: 'integration-check', role: null, output: '在临时合并提交上重新执行检查并记录证据，核对基线未变化。', next: '检查通过且基线稳定则 fast-forward，否则 held。' },
  { id: 'fast-forward', role: null, output: '记录目标提交，仅允许快进更新基线分支。', next: '成功后进入 merged。' },
  { id: 'merged', role: null, output: '记录已合入的提交与工单完成状态。', next: '解除相应依赖，可手动执行 retro。' },
  { id: 'held', role: null, output: '保留拦截原因和已有证据，等待人工处理。', next: '人工核实后可用 retry 发起新一轮 queued，或执行 retro。' },
  { id: 'failed', role: null, output: '记录执行异常或协调器中断。各阶段发生执行错误均可能进入 failed。', next: '人工排障后可用 retry 重新入队，或执行 retro。' },
  { id: 'retro', role: null, output: '按需汇总队列、检查与返工证据，形成改进建议。', next: '人工筛选后可作为新工单入队，不自动改变流程。' }
].map(Object.freeze))

const titles = Object.freeze({
  coordinator: 'Coordinator',
  spec: 'Planner',
  build: 'Builder',
  review: 'Inspector',
  repair: 'Fixer',
  approve: 'Approver'
})
const defaultPrefix = 'Factory'
const maxPrefix = 128 - 1 - Math.max(...Object.values(titles).map(title => title.length))
const plainObject = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))

function label(value, field, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      ['.', '..'].includes(value.trim()) || /[\/\\:\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)) {
    throw new Error('无效的 Orca ' + field)
  }
  return value.trim()
}

// Conservative collision detection only. Binding always requires the exact name.
export const orcaNameKey = name => typeof name === 'string' ? name.normalize('NFKC').toLowerCase() : ''

export function orcaGroupName(instance) {
  return orcaTeam(instance).name + ' Team'
}

export function orcaTeam(value = {}) {
  if (!plainObject(value) || Object.keys(value).some(key => !['name', 'prefix'].includes(key))) {
    throw new Error('Orca orcaTeam 必须是仅含 name、prefix 的对象')
  }
  const { name = value.prefix === undefined ? defaultPrefix : value.prefix, prefix = name } = value
  return { name: label(name, 'orcaTeam.name', 64 - ' Team'.length), prefix: label(prefix, 'orcaTeam.prefix', maxPrefix) }
}

export function botMap(team = {}, overrides, instance) {
  if (instance !== undefined && overrides !== undefined) {
    throw new Error('Orca 配置不能同时指定 orcaTeam 和 orcaBots')
  }
  const { prefix } = orcaTeam(instance)
  const bots = Object.fromEntries(Object.entries(titles).map(([role, title]) => [role, prefix + ' ' + title]))
  if (instance !== undefined) return bots
  for (const mapping of [team.bots, overrides]) {
    if (mapping === undefined) continue
    if (!plainObject(mapping)) throw new Error('Orca 机器人映射必须是岗位到名称的对象')
    for (const [role, name] of Object.entries(mapping)) {
      if (!Object.hasOwn(titles, role)) throw new Error('未知 Orca 岗位 ' + role)
      bots[role] = label(name, '机器人名称 ' + role, 128)
    }
  }
  return bots
}
