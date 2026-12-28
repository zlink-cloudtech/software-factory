import { readFileSync } from 'node:fs'

export const ROLES = Object.freeze(['spec', 'tech', 'build', 'review', 'repair', 'approve'])

export const ORCA_ROLES = Object.freeze(['coordinator', ...ROLES])

// Upgrade team definitions, never infer native robot identities.
export function withTechRole(team) {
  if (!plainObject(team?.roles) || Object.hasOwn(team.roles,'tech')) return team
  const standard = JSON.parse(readFileSync(new URL('../teams/standard.json',import.meta.url),'utf8'))
  return {...team,roles:{...team.roles,tech:standard.roles.tech}}
}

export const TICKET_STATES = Object.freeze([
  'queued', 'running', 'planned', 'candidate', 'needs-clarification', 'needs-human', 'merge-queued', 'pr-ready', 'pr-open', 'rejected', 'merged', 'held', 'failed'
])

export const WORKER_BOUNDARY = '所有机器人只提供证据或建议，无权裁定门禁。禁止执行 factory approve 或 factory reject，禁止代替操作员执行 factory pr open、factory pr sync 或自行推送和合并，禁止读写审批凭证、修改工单状态或自身规则。'
export const EVIDENCE_ROLE = '仅供人工按需调用，整理候选提交、检查记录、评审意见、可选的模型复核建议及证据缺口，不参与自动流程，无审批权。'

export function permissionFor(role) {
  return role === 'build' || role === 'repair' ? 'workspace-write' : 'read-only'
}

// Stage ids follow engine.mjs. "next" explains routing, including manual actions;
// it is not an instruction to a worker to invoke another agent.
export const WORKFLOW = Object.freeze([
  { id: 'queued', role: null, output: '工单 ID、标题、正文和已入队的依赖。', next: '依赖全部 merged 且有空闲工位时进入 start，否则等待。' },
  { id: 'start', role: null, output: '串行核对干净的基线分支，记录基线提交并创建独立工作树。', next: '就绪后进入 spec，基线不合要求则 held。' },
  { id: 'spec', role: 'spec', output: '产品或技术入口岗一次起草目标、范围与可验收的结果。', next: '进入 clarify，后续从已有草案续跑。' },
  { id: 'clarify', role: 'spec', output: '入口岗每轮最多五题，根据已有答复持续澄清，无新问题时交付规格。', next: '有待决项转 needs-clarification，无新问题时进入 tech。' },
  { id: 'needs-clarification', role: null, output: '保留草案和待答问题，释放工位。', next: '本轮全部答完后重新入队，继续扫描。' },
  { id: 'tech', role: 'tech', output: '开发线技术计划：把已就绪需求拆成可验证任务并关联验收或写明技术支撑理由，不回写需求。', next: '开发前机器门禁核对引用、覆盖、验证路径与依赖；不合规则带错误修订重跑，不清空需求侧。' },
  { id: 'spec-check', role: 'review', output: '独立核对每条验收条件，提供原文证据和定位明确的发现。', next: '证据交 spec-gate，不给出批准或拒绝指令。' },
  { id: 'spec-fix', role: 'repair', output: '只读修正规格，不写代码，不代答。', next: '再次验证结构并由 spec-check 独立复核。' },
  { id: 'spec-gate', role: null, output: '验证产品规格字段、结构与独立证据及修复预算，不要求实施任务。', next: '通过后进入 issue，结构不合规则 spec-fix，证据不足或修复耗尽则 held。' },
  { id: 'issue', role: null, output: '引擎在目标仓库同步一张 Issue，配置 none 时跳过。', next: '启用 pipelines 时确认回执后停在 planned，等待人工就绪与独立开发调度。单队列继续 build，失败则 held。' },
  { id: 'build', role: 'build', output: '在获派工作树实现需求、补充测试，列出变更文件、验收条件对应的自测命令、结果与局限。', next: '引擎检查变更范围并提交，再进入 check。触发保护规则则 held。' },
  { id: 'check', role: null, output: '在全新工作树检出候选提交，记录检查命令、提交、退出状态与输出。', next: '通过则 review，未通过且仍有修复额度则 repair，额度耗尽则 held。' },
  { id: 'review', role: 'review', output: '只读核对规格和候选差异，逐项记录证据、复现步骤、预期与实际结果，列出未验证项。', next: '评审意见仅供参考。启用 pipelines 时交给调度端核验 candidate，单队列进入 policy，不根据回复内容决定返修、放行或拦截。' },
  { id: 'repair', role: 'repair', output: '复现机器检查报告的失败，最小化修复并记录回归验证、未解决项。', next: '引擎重新检查变更范围并提交，回到 check。触发保护规则则 held。' },
  { id: 'policy', role: null, output: '引擎根据项目策略、工单人工确认标记和实际 Git 差异记录处理依据。', next: '需要人工确认时进入 needs-human，否则进入 merge-queued。' },
  { id: 'needs-human', role: null, output: '等待人工核实工单、候选提交和检查证据。机器人不能代签。', next: '人工批准进入 merge-queued，人工拒绝进入 rejected。' },
  { id: 'rejected', role: null, output: '记录人工拒绝或 PR 关闭未合并。', next: '工单终止，不解除依赖。' },
  { id: 'merge-queued', role: null, output: '持久化已通过门禁的候选，等待串行合并。', next: '轮到本候选时进入 integrate，仍须通过集成检查。' },
  { id: 'integrate', role: null, output: '基于最新干净基线在临时工作树合并候选，再次检查变更范围。', next: '通过后进入 integration-check，基线历史被改写、合并冲突或触发保护规则则 held。' },
  { id: 'integration-check', role: null, output: '在临时合并提交上重新执行检查并记录证据，核对基线未变化。', next: '检查通过且基线稳定时，默认 local 进入 fast-forward，delivery.mode 为 pull-request 则进入 pr-ready。检查失败或基线移动时 held。' },
  { id: 'fast-forward', role: null, output: '记录目标提交，仅允许快进更新基线分支。', next: '成功后进入 merged。' },
  { id: 'pr-ready', role: null, output: '候选已通过集成复测，本地基线未快进。', next: '由操作员执行 factory pr open <ID> 推送候选并创建或复用 GitHub PR，成功后进入 pr-open。若本地基线前进，返回 merge-queued 复测。' },
  { id: 'pr-open', role: null, output: '记录 GitHub PR 编号，工单依赖仍未解除。', next: 'GitHub 合并且本地基线同步后，由操作员执行 factory pr sync <ID>，核验通过才进入 merged。若 PR 关闭未合并，同步后进入 rejected。' },
  { id: 'merged', role: null, output: '记录已合入的提交与工单完成状态。', next: '解除相应依赖，可手动执行 retro。' },
  { id: 'held', role: null, output: '保留拦截原因和已有证据，等待人工处理。', next: '人工核实后可用 retry 发起新一轮 queued，或执行 retro。' },
  { id: 'failed', role: null, output: '记录执行异常或协调器中断。各阶段发生执行错误均可能进入 failed。', next: '人工排障后可用 retry 重新入队，或执行 retro。' },
  { id: 'retro', role: null, output: '按需汇总队列、检查与返工证据，形成改进建议。', next: '人工筛选后可作为新工单入队，不自动改变流程。' }
].map(Object.freeze))

const titles = Object.freeze({
  coordinator: 'Coordinator',
  spec: 'Planner',
  tech: 'Tech Planner',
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
