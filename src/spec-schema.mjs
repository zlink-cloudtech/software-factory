import { ticketKind } from './productivity.mjs'

const types = ['feat', 'bug', 'doc', 'refactor']
const invalidType = '无效的需求类型，支持 feat、bug、doc、refactor'
const maxItems = 64
const maxText = 2000

export function requirementType(type, kind = 'software') {
  if (type === undefined) return ticketKind(kind) === 'software' ? 'feat' : 'doc'
  if (!types.includes(type)) throw Error(invalidType)
  return type
}

export function planningEntry(type, entry) {
  const value = entry === undefined ? (['bug','refactor'].includes(type) ? 'technical' : 'product') : entry
  if (!['product','technical'].includes(value)) throw Error('需求入口须为 product 或 technical')
  if (type === 'feat' && value !== 'product') throw Error('feat 从 product 入口起草')
  return value
}

export function planningRole(phase, entry) {
  if (phase === 'spec' || phase === 'clarify') return entry === 'technical' ? 'tech' : 'spec'
  if (phase === 'tech') return 'tech'
  if (phase === 'spec-check') return 'review'
  if (phase === 'spec-fix') return 'repair'
}

const noUI = { applicable: false, reason: '{{说明为何不涉及用户界面}}' }
const acceptanceTemplate = () => [{ id: 'AC1', expected: '{{可观察的预期结果}}', verify: '{{可复现的前提、操作与核对步骤}}' }]
const reviewTemplate = {
  coverage: [{ id: 'AC1', evidence: '{{本条 expected 或 verify 的连续原文}}' }],
  findings: [{ path: 'acceptance[0].verify', quote: '{{该字段原文摘录}}', reason: '{{问题、影响与改进建议}}' }]
}

// The CLI, worker prompts and structural check all use the same field list.
export function specTemplate(type) {
  const common = {
    goal: '{{用户要达成的目标}}',
    scope: '{{本次交付范围}}',
    nonGoals: '{{明确排除的范围}}',
    tasks: [{ id: 'T1', title: '{{可独立交付的任务}}', acceptance: ['AC1'] }],
    acceptance: acceptanceTemplate()
  }
  switch (requirementType(type)) {
    case 'bug': return {
      ...common, reproduce: '{{复现条件和步骤}}', actual: '{{实际现象}}', expected: '{{修复后的行为}}'
    }
    case 'doc': return {
      ...common, audience: '{{使用者}}', deliverable: '{{交付物及位置}}'
    }
    case 'refactor': return {
      ...common, invariants: '{{必须保持的外部行为}}', regression: '{{回归验证范围与方法}}'
    }
    case 'feat': return {
      ...common,
      users: '{{目标用户与角色}}',
      motivation: '{{当前痛点与用户价值}}',
      scenarios: [{ priority: 'P1', scenario: '{{情境、操作及结果}}', rationale: '{{优先级理由}}', test: '{{独立验证方法}}' }],
      constraints: '{{角色权限、数据可见范围及边界约束}}',
      assumptions: '{{假设及依据}}',
      metrics: '{{含数字的用户成功指标}}',
      ux: { journey: '{{从入口到完成的用户旅程}}', recovery: '{{失败后的反馈与恢复路径}}' },
      ui: {
        applicable: true, interaction: '{{交互与反馈}}', loading: '{{加载状态}}', empty: '{{空状态}}',
        error: '{{错误状态}}', success: '{{成功状态}}', responsive: '{{不同尺寸下的布局}}', accessibility: '{{无障碍操作}}'
      }
    }
  }
}

const decision = /\b(?:tbd|tbc|todo|fixme|needs?\s+clarification|placeholder|xxx+)\b|待(?:澄清|补充|确认|填写|完善)(?![)」”"]?(?:状态|标签)|项(?!\s*[:?？])|工单|与|及|」|”)|(?<!等)待定/i
const unresolved = /占位符|\{\{|^(?:无|暂无|不适用|略|占位|n\/?a|none|null|undefined|<[^>]+>)$/i
const normalized = value => value.normalize('NFKC').replace(/\p{Cf}/gu, '').trim()

// Identify explicit open decisions by field, even in escaped JSON.
// A reply about scope never clears an unrelated question about permissions.
export function openDecisions(spec) {
  const paths = []
  function visit(value, path) {
    if (typeof value === 'string' && decision.test(normalized(value))) paths.push(path)
    if (value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) {
        visit(child, Array.isArray(value) ? path + '[' + name + ']' : path ? path + '.' + name : name)
      }
    }
  }
  visit(spec, '')
  return paths
}

function checkShape(template, value, path, issues, editable) {
  function invalid(message, field = path) {
    issues.push(message)
    editable?.add(field)
  }
  if (Array.isArray(template)) {
    const min = path === 'review.findings' ? 0 : 1
    if (!Array.isArray(value) || value.length < min || value.length > maxItems) {
      invalid(path + ' 必须是含 ' + min + ' 至 ' + maxItems + ' 项的数组')
      return
    }
    for (let i = 0; i < value.length; i++) checkShape(template[0], value[i], path + '[' + i + ']', issues, editable)
  } else if (typeof template === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      invalid(path + ' 必须是对象')
      return
    }
    const unknown = Object.keys(value).find(key => !Object.hasOwn(template, key))
    if (unknown !== undefined) {
      issues.push(path + ' 含未知字段 ' + unknown.slice(0,100))
      // Quote unknown keys to avoid granting edits to lookalike nested paths.
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(template,key)) editable?.add(path+'['+JSON.stringify(key)+']')
      }
    }
    for (const [key, field] of Object.entries(template)) {
      checkShape(field, Object.hasOwn(value, key) ? value[key] : undefined, path + '.' + key, issues, editable)
    }
  } else if (typeof template === 'boolean') {
    if (value !== template) invalid(path + ' 必须是布尔值 ' + template)
  } else if (typeof value !== 'string' || value.length > maxText || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    invalid(path + ' 必须是最多 ' + maxText + ' 字的文本')
  } else {
    const text = normalized(value)
    if (!/[\p{L}\p{N}]/u.test(text) || (path.startsWith('spec.') && (decision.test(text) || unresolved.test(text)))) invalid(path + ' 为空、含占位符或待澄清')
  }
}

function uniqueIds(rows, path, pattern, issues, editable) {
  const ids = new Set()
  for (const [index, { id }] of rows.entries()) {
    if (!pattern.test(id) || ids.has(id)) {
      issues.push(path + '[' + index + '].id 格式无效或重复')
      editable?.add('spec.'+path+'['+index+'].id')
    }
    ids.add(id)
  }
  return ids
}

const acId = /^AC[1-9]\d{0,3}$/

const missingReason = ui => !ui.applicable && /^(?:无|没有|不涉及|无需|no)\s*(?:用户)?(?:界面|ui)[。.]?$/i.test(normalized(ui.reason))

// The validator grants a repair only at fields that failed. Diagnostic
// text and model findings are never interpreted as repair permissions.
export function validateSpec(type, spec, editable) {
  if (!types.includes(type)) return [invalidType]
  const template = specTemplate(type)
  if (type === 'feat' && spec?.ui?.applicable === false) template.ui = noUI
  const issues = []
  const invalid = (path,message) => {
    editable?.add('spec.'+path)
    issues.push(message)
  }
  checkShape(template, spec, 'spec', issues, editable)
  if (issues.length) {
    // Independent ID defects can be repaired alongside other shape errors.
    const hasIds = rows => Array.isArray(rows) && rows.length <= maxItems && rows.every(row => typeof row?.id === 'string')
    if (hasIds(spec?.tasks)) uniqueIds(spec.tasks,'tasks',/^T[1-9]\d{0,3}$/,issues,editable)
    if (hasIds(spec?.acceptance)) uniqueIds(spec.acceptance,'acceptance',acId,issues,editable)
    return issues
  }

  if (normalized(spec.scope) === normalized(spec.nonGoals)) invalid('nonGoals','scope 与 nonGoals 不能相同')
  if (type === 'bug' && normalized(spec.actual) === normalized(spec.expected)) invalid('expected','actual 与 expected 不能相同')
  if (type === 'feat') {
    if (!spec.scenarios.some(row => row.priority === 'P1')) {
      issues.push('scenarios 缺少 P1 场景')
      spec.scenarios.forEach((_,i) => editable?.add('spec.scenarios['+i+'].priority'))
    }
    for (const [index, row] of spec.scenarios.entries()) {
      if (!/^P[1-9]\d?$/.test(row.priority)) invalid('scenarios['+index+'].priority','scenarios[' + index + '].priority 必须为 P1 至 P99')
    }
    if (missingReason(spec.ui)) {
      invalid('ui.reason','ui.reason 须说明为何不涉及界面')
    }
    if (!/\d/.test(normalized(spec.metrics))) invalid('metrics','metrics 缺少量化目标')
  }

  uniqueIds(spec.tasks, 'tasks', /^T[1-9]\d{0,3}$/, issues, editable)
  const ids = uniqueIds(spec.acceptance, 'acceptance', acId, issues, editable)
  if (issues.length) return issues
  const covered = new Set()
  for (const [i,task] of spec.tasks.entries()) {
    const field = 'tasks['+i+'].acceptance'
    if (new Set(task.acceptance).size !== task.acceptance.length) invalid(field,task.id + ' 重复引用验收条件')
    for (const [index, id] of task.acceptance.entries()) {
      if (!ids.has(id)) invalid(field,task.id + '.acceptance[' + index + '] 引用了未知验收条件')
      covered.add(id)
    }
  }
  for (const [i,{ id, expected, verify }] of spec.acceptance.entries()) {
    if (!covered.has(id)) {
      issues.push(id + ' 未被任务覆盖')
      spec.tasks.forEach((_,j) => editable?.add('spec.tasks['+j+'].acceptance'))
    }
    if (normalized(expected) === normalized(verify)) invalid('acceptance['+i+'].verify',id + ' 的 expected 与 verify 不能相同')
  }
  return issues
}

// A finding must point at the quoted text. Its opinion never decides the gate.
export function quotedField(spec, path) {
  if (!/^[a-zA-Z]+(?:\[\d+\]|\.[a-zA-Z]+)*$/.test(path)) return
  let field = spec
  for (const key of path.match(/[a-zA-Z]+|\d+/g)) {
    if (!field || typeof field !== 'object' || !Object.hasOwn(field, key)) return
    field = field[key]
  }
  return typeof field === 'string' ? field : undefined
}

export function validateReview(spec, review) {
  const issues = []
  checkShape(acceptanceTemplate(), spec?.acceptance, 'spec.acceptance', issues)
  checkShape(reviewTemplate, review, 'review', issues)
  if (issues.length) return issues

  const ids = uniqueIds(spec.acceptance, 'acceptance', acId, issues)
  const coverage = uniqueIds(review.coverage, 'coverage', acId, issues)
  if (issues.length) return issues
  for (const id of ids) if (!coverage.has(id)) issues.push('coverage 缺少 ' + id)
  for (const { id, evidence } of review.coverage) {
    const ac = spec.acceptance.find(row => row.id === id)
    if (!ac || ![ac.expected, ac.verify].some(text =>
      text.includes(evidence) && evidence.trim().length >= Math.min(4, text.trim().length))) {
      issues.push('coverage 的 ' + id + ' 证据必须摘自对应 expected 或 verify')
    }
  }
  for (const [index, { path, quote }] of review.findings.entries()) {
    if (!quotedField(spec, path)?.includes(quote)) issues.push('findings[' + index + '] 的摘录与字段不符')
  }
  return issues
}

export function specPrompt(phase, type) {
  const name = requirementType(type)
  const intro = '需求类型 ' + name + '。本阶段只读，禁止修改文件、代签或裁定门禁。只输出一个 JSON 对象，不加 Markdown、前后说明或额外字段。总输出不得超过 128 KiB。'
  const limits = '每个文本字段最多 ' + maxText + ' 字，每个数组最多 ' + maxItems + ' 项。'
  if (phase === 'spec-check') return [
    intro,
    '独立审查规格的结构、完整性与准确性。逐项核对范围、任务覆盖、可复验性、边界条件、矛盾和依据，检查适用的 UX 和 UI 要求。禁止输出 verdict 或评分。',
    '输出格式 ' + JSON.stringify(reviewTemplate),
    'coverage 须为每条验收条件恰好列一项，id 原样照录，evidence 逐字摘录该条 expected 或 verify 的完整内容或至少四个字符，不能概括或跨条引用。',
    'findings 仅作建议，无问题时为 []。path 从规格根字段起，数组下标从 0 起，quote 必须逐字摘录该字段。' + limits
  ].join('\n')

  const {tasks,...outcome} = specTemplate(name)
  if (phase === 'tech') return [
    intro, '将已澄清的交付结果转化为可执行的技术任务。结合架构库与现有代码，自主选择合理的任务粒度、实施顺序和验证方法。保留上游意图，禁止修改目标、范围、验收条件或补造需求。',
    '只返回 ' + JSON.stringify({tasks}),
    '任务编号 T1 至 T9999，各不重复。每个任务用 acceptance 引用至少一个现有验收编号，不重复，所有验收条件都须覆盖。' + limits
  ].join('\n')

  let action
  switch (phase) {
    case 'spec':
      action = '仅起草一次。依据工单及适用资料，描述用户需要什么、为何需要及如何验收。只输出规格对象本身。影响范围、权限或验证且无法确定的决策用“待澄清”标记，不代用户作答。'
      break
    case 'clarify':
      action = [
        '每轮最多五题，答完后重新扫描，不设总轮数。结合 answers 数组中已有答复，检查范围、数据、权限与隐私、交互、质量、依赖、故障与恢复、约束、术语、验收及剩余占位符。',
        '遇到明显歧义或影响交付、验证的未决事项须确认，按影响选择本轮 1 至 5 个问题，不凑数。优先按 feedback 中的未决字段顺序提问。默认省略 field。只有 feedback 明确列出未决字段时才可填写 field，且每个列出的路径最多用一次。没有列表时，所有问题都必须省略 field。严禁代答或重复已解决的问题。给出 2 至 5 个互斥选项及各自影响，允许自由回答。没有合适的选项时省略 options。问题和每个选项均为不超过 1600 字的单行文本。',
        '提问只输出 {"questions":[{"question":"具体问题","options":["选项一","选项二"]}]}。没有新问题时将答复写回对应字段，消除矛盾，只输出包含 spec 唯一键的对象，值为完整规格对象。'
      ].join('\n')
      break
    case 'spec-fix':
      action = '依据校验反馈、工单和已确认答复修正规格，保留无关内容，只输出完整规格对象本身。禁止代答未决问题、捏造依据或擅改已确认的范围。如仍缺关键答案，保留“待澄清”供拦截。'
      break
    default: throw Error('未知的规格阶段')
  }
  return [
    intro, action,
    '替换占位符，按本轮结构返回必填字段。' + limits + '数组不能为空。验收 ID 用 AC1 至 AC9999，各自唯一。',
    phase === 'spec-fix' ? '只修正校验指出的问题，保持未受影响的验收条件及任务映射。' : '只定义交付结果和验收条件，tasks 由后续技术规划生成。',
    phase === 'clarify' ? '完成时的输出结构 ' + JSON.stringify({spec:outcome}) : '规格结构 ' + JSON.stringify(phase === 'spec-fix' ? { ...outcome,tasks } : outcome),
    ...(name === 'feat' ? [
      '场景按 P1 至 P99 标注优先级，至少有一个 P1。覆盖主流程和关键异常，列明权限、假设依据和含数字的用户成功指标。无论是否有界面均需 UX 旅程与失败恢复。',
      '有 UI 时填写全部界面字段。无 UI 时将整个 ui 字段值替换为 ' + JSON.stringify(noUI) + '，说明具体原因。'
    ] : [])
  ].join('\n')
}
