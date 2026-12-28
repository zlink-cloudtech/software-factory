import { ticketKind } from './productivity.mjs'

export const SPEC_VERSION = 1
export const PLAN_VERSION = 1

const types = ['feat', 'bug', 'doc', 'refactor', 'research']
const invalidType = '无效的需求类型，支持 feat、bug、doc、refactor、research'
const maxItems = 64
const maxText = 2000
const maxTitle = 200

export function requirementType(type, kind = 'software') {
  if (type === undefined) return ticketKind(kind) === 'software' ? 'feat' : 'doc'
  if (!types.includes(type)) throw Error(invalidType)
  return type
}

// Refactor and technical bugs stay on the technical entry. Every other type,
// including a product-behavior bug, can be drafted from the product entry.
export function planningEntry(type, entry) {
  const kind = requirementType(type)
  const fallback = ['bug', 'refactor'].includes(kind) ? 'technical' : 'product'
  const value = entry === undefined || entry === 'auto' ? fallback : entry
  if (!['product', 'technical'].includes(value)) throw Error('需求入口须为 product 或 technical')
  if (kind === 'feat' && value !== 'product') throw Error('feat 从 product 入口起草')
  if (kind === 'research' && value !== 'product') throw Error('research 从 product 入口起草')
  return value
}

export function planningRole(phase, entry) {
  if (phase === 'spec' || phase === 'clarify') return entry === 'technical' ? 'tech' : 'spec'
  if (phase === 'tech') return 'tech'
  if (phase === 'spec-check') return 'review'
  if (phase === 'spec-fix') return 'repair'
}

const AC = /^AC[1-9]\d{0,2}$/
const F = /^F[1-9]\d{0,2}$/
const TASK = /^T[1-9]\d{0,2}$/
const SC = /^SC[1-9]\d{0,2}$/
const STORY = /^US[1-9]\d{0,2}$/
const PRIORITY = /^P[1-9]\d?$/

const noUI = { applicable: false, reason: '{{说明为何不涉及用户界面}}' }
const acTemplate = () => [{ id: 'AC1', expected: '{{可观察的预期结果}}', verify: '{{可复现的前提、操作与核对步骤}}' }]
const scenarioTemplate = () => ({
  id: 'SC1',
  title: '{{场景名称}}',
  priority: 'P1',
  story: 'US1',
  features: ['F1'],
  given: '{{情境与前提}}',
  when: '{{用户操作}}',
  then: '{{可观察结果}}',
  acceptance: acTemplate()
})
const storyTemplate = () => [{ id: 'US1', as: '{{谁}}', want: '{{想要什么能力}}', so: '{{为了解决什么问题}}' }]
const featureTemplate = () => [{ id: 'F1', title: '{{功能名称}}', description: '{{能力说明}}' }]
const reviewTemplate = {
  coverage: [{ id: 'AC1', evidence: '{{本条 expected 或 verify 的连续原文}}' }],
  findings: [{ path: 'scenarios[0].acceptance[0].verify', quote: '{{该字段原文摘录}}', reason: '{{问题、影响与改进建议}}' }]
}

// The CLI, worker prompts and structural check all use the same field list.
// Product Specs carry no implementation tasks: tasks belong to the Technical Plan.
export function specTemplate(type) {
  const common = {
    version: '{{规格版本，如 1.0}}',
    goal: '{{用户要达成的目标}}',
    scope: '{{本次交付范围}}',
    nonGoals: '{{明确排除的范围}}'
  }
  switch (requirementType(type)) {
    case 'bug': return {
      ...common, reproduce: '{{复现条件和步骤}}', actual: '{{实际现象}}', expected: '{{修复后的行为}}',
      acceptance: acTemplate()
    }
    case 'doc': return {
      ...common, audience: '{{读者}}', information: '{{读者需要获得的信息}}',
      acceptance: acTemplate()
    }
    case 'refactor': return {
      ...common, invariants: '{{必须保持的不变量}}', regression: '{{回归验证范围}}',
      acceptance: acTemplate()
    }
    case 'research': return {
      ...common,
      question: '{{研究问题}}',
      hypothesis: '{{可验证假设，或待比较的几种解释}}',
      budget: '{{投入预算，可只写时间上限}}',
      stop: '{{停止条件}}'
    }
    case 'feat': return {
      ...common,
      stories: storyTemplate(),
      scenarios: [scenarioTemplate()],
      features: featureTemplate(),
      rules: optional,
      constraints: optional,
      journey: optional,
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

const present = value => Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && !(typeof value === 'string' && !value.trim())

// Walk a shape descriptor. Arrays declare their minimum length; an object
// entry marked `optional` is skipped when the submitted value is empty.
function checkShape(shape, value, path, issues, editable) {
  function invalid(message, field = path) {
    issues.push(message)
    editable?.add(field)
  }
  if (shape.kind === 'array') {
    const min = shape.min ?? 0
    if (!Array.isArray(value) || value.length < min || value.length > maxItems) {
      invalid(path + ' 必须是含 ' + min + ' 至 ' + maxItems + ' 项的数组')
      return
    }
    for (let i = 0; i < value.length; i++) checkShape(shape.items, value[i], path + '[' + i + ']', issues, editable)
  } else if (shape.kind === 'object' || typeof shape === 'function') {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      invalid(path + ' 必须是对象')
      return
    }
    const fields = typeof shape === 'function' ? shape(value) : shape.fields
    const unknown = Object.keys(value).find(key => !Object.hasOwn(fields, key))
    if (unknown !== undefined) {
      issues.push(path + ' 含未知字段 ' + String(unknown).slice(0, 100))
      // Quote unknown keys to avoid granting edits to lookalike nested paths.
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(fields, key)) editable?.add(path + '[' + JSON.stringify(key) + ']')
      }
    }
    for (const [key, field] of Object.entries(fields)) {
      const optional = field.optional === true
      const child = path + '.' + key
      if (optional && !present(value[key])) continue
      checkShape(optional ? field.shape : field, Object.hasOwn(value, key) ? value[key] : undefined, child, issues, editable)
    }
  } else if (shape.kind === 'boolean') {
    if (value !== shape.value) invalid(path + ' 必须是布尔值 ' + shape.value)
  } else if (typeof value !== 'string' || value.length > maxText || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    invalid(path + ' 必须是最多 ' + maxText + ' 字的文本')
  } else {
    const text = normalized(value)
    if (!/[\p{L}\p{N}]/u.test(text) || (path.startsWith('spec.') && (decision.test(text) || unresolved.test(text)))) invalid(path + ' 为空、含占位符或待澄清')
  }
}

function uniqueRows(rows, path, pattern, issues, editable, label = 'id') {
  const ids = new Set()
  for (const [index, row] of rows.entries()) {
    const id = row?.[label]
    if (typeof id !== 'string' || !pattern.test(id) || ids.has(id)) {
      issues.push(path + '[' + index + '].' + label + ' 格式无效或重复')
      editable?.add('spec.' + path + '[' + index + '].' + label)
    } else ids.add(id)
  }
  return ids
}

const missingReason = ui => !ui.applicable && /^(?:无|没有|不涉及|无需|no)\s*(?:用户)?(?:界面|ui)[。.]?$/i.test(normalized(ui.reason))

export function isFeatSpec(spec) {
  return !!spec && typeof spec === 'object' && !Array.isArray(spec) &&
    (Array.isArray(spec.scenarios) || Array.isArray(spec.features) || Array.isArray(spec.stories))
}

const legacyScenario = row => row && typeof row === 'object' && 'scenario' in row && !('title' in row)

// Orders of magnitude and section lists shared by the validator and renderer.
export function acceptanceRows(type, spec) {
  if (requirementType(type) === 'feat') {
    const rows = []
    if (Array.isArray(spec?.scenarios)) for (const scenario of spec.scenarios) {
      if (Array.isArray(scenario?.acceptance)) rows.push(...scenario.acceptance)
    }
    if (Array.isArray(spec?.journey)) rows.push(...spec.journey)
    return rows.filter(row => row && typeof row === 'object' && typeof row.id === 'string')
  }
  return Array.isArray(spec?.acceptance) ? spec.acceptance.filter(row => row && typeof row === 'object' && typeof row.id === 'string') : []
}

export function acceptedIds(type, spec) {
  return acceptanceRows(type, spec).map(row => row.id).filter(id => AC.test(id))
}

function registerAcceptance(rows, path, all, issues, editable) {
  for (const [index, row] of rows.entries()) {
    const id = row?.id
    if (typeof id !== 'string' || !AC.test(id) || all.has(id)) {
      issues.push(path + '[' + index + '].id 格式无效或重复')
      editable?.add('spec.' + path + '[' + index + '].id')
      continue
    }
    all.set(id, row)
    if (normalized(row.expected) === normalized(row.verify))
      issues.push(path + '[' + index + '].verify 的 ' + id + ' expected 与 verify 不能相同')
  }
}

function copyOfGlobal(row, spec, field) {
  const global = spec[field]
  if (typeof global !== 'string') return false
  const needle = normalized(global)
  if (needle.length < 8) return false
  const texts = []
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === 'string' && !['id', 'priority', 'story', 'title'].includes(key)) texts.push(value)
  }
  if (Array.isArray(row.features)) texts.push(...row.features.filter(v => typeof v === 'string'))
  return texts.some(text => normalized(text).includes(needle))
}

export function validateSpec(type, spec, editable, options = {}) {
  if (!types.includes(type)) return [invalidType]
  const issues = []
  // A registered pre-split specification may still carry its old task list;
  // it is only read back, never produced, so it stays outside the new model.
  const legacyTasks = options.legacy === true && spec && typeof spec === 'object' && !Array.isArray(spec) &&
    Object.hasOwn(spec, 'tasks')
  const readable = legacyTasks ? (() => { const copy = { ...spec }; delete copy.tasks; return copy })() : spec
  const invalid = (path, message) => {
    editable?.add('spec.' + path)
    issues.push(message)
  }

  if (type === 'research') {
    checkShape(researchShape(), readable, 'spec', issues, editable)
    if (issues.length) return issues
    const required = [['question', '研究问题'], ['hypothesis', '可验证假设'], ['budget', '投入预算'], ['stop', '停止条件']]
    for (const [field, name] of required) {
      if (!present(spec[field])) {
        issues.push('缺少' + name + '（' + field + '）')
        editable?.add('spec.' + field)
      }
    }
    const hypothesis = typeof spec.hypothesis === 'string' ? normalized(spec.hypothesis) : ''
    if (hypothesis) {
      const parts = hypothesis.split(/[；;。\n]|\s+或\s+|\s*alternatively\b/i).map(part => part.trim()).filter(part => part.length > 3)
      const exploratory = /探索|待比较|备选|比较|explor|alternative|open[- ]question/i.test(hypothesis)
      if (parts.length < 2 && !exploratory) {
        issues.push('假设需可验证：写出待比较的几种解释，或注明属于探索性并说明理由')
        editable?.add('spec.hypothesis')
      }
    }
    if (typeof spec.budget === 'string' && !/时间|小时|天|周|月|时间上限|time|hour|day|week|month|\d/i.test(spec.budget)) {
      issues.push('投入预算须写明时间上限')
      editable?.add('spec.budget')
    }
    return issues
  }

  if (type === 'feat') {
    const legacy = isFeatSpec(readable) && Array.isArray(readable?.scenarios) && readable.scenarios.some(legacyScenario)
    if (legacy) {
      checkShape(featLegacyShape(), readable, 'spec', issues, editable)
      if (issues.length) return issues
      return validateLegacyFeat(spec, issues, editable)
    }
    checkShape(featShape(), readable, 'spec', issues, editable)
    if (issues.length) return issues
    const storyIds = uniqueRows(spec.stories, 'stories', STORY, issues, editable)
    uniqueRows(spec.scenarios, 'scenarios', SC, issues, editable)
    const featureIds = uniqueRows(spec.features, 'features', F, issues, editable)
    const all = new Map()
    const usedFeatures = new Set()
    for (const [i, row] of spec.scenarios.entries()) {
      if (!storyIds.has(row.story)) {
        issues.push('scenarios[' + i + '].story 引用了不存在的用户故事 ' + String(row.story).slice(0, 40))
        editable?.add('spec.scenarios[' + i + '].story')
      }
      if (!PRIORITY.test(row.priority)) invalid('scenarios[' + i + '].priority', 'scenarios[' + i + '].priority 必须为 P1 至 P99')
      if (!Array.isArray(row.features)) {
        issues.push('scenarios[' + i + '].features 必须是数组')
      } else {
        const seen = new Set()
        for (const [index, id] of row.features.entries()) {
          if (seen.has(id)) invalid('scenarios[' + i + '].features[' + index + ']', '场景 ' + row.id + ' 重复引用功能')
          seen.add(id)
          if (!featureIds.has(id)) {
            issues.push('scenarios[' + i + '].features[' + index + '] 引用了不存在的功能 ' + String(id).slice(0, 40))
            editable?.add('spec.scenarios[' + i + '].features[' + index + ']')
          } else usedFeatures.add(id)
        }
      }
      registerAcceptance(row.acceptance, 'scenarios[' + i + '].acceptance', all, issues, editable)
      for (const field of ['rules', 'constraints', 'goal']) if (copyOfGlobal(row, spec, field)) {
        issues.push('scenarios[' + i + '] 复制了全局 ' + field + ' 原文，只能引用')
        editable?.add('spec.scenarios[' + i + '].then')
      }
    }
    for (const [i, row] of (spec.journey ?? []).entries()) registerAcceptance([row], 'journey[' + i + ']', all, issues, editable)
    for (const id of featureIds) if (!usedFeatures.has(id)) {
      issues.push('功能 ' + id + ' 未被任何场景引用')
      editable?.add('spec.features')
    }
    if (!spec.scenarios.some(row => row.priority === 'P1')) {
      issues.push('scenarios 缺少 P1 场景')
      spec.scenarios.forEach((_, i) => editable?.add('spec.scenarios[' + i + '].priority'))
    }
    if (missingReason(spec.ui)) invalid('ui.reason', 'ui.reason 须说明为何不涉及界面')
    if (normalized(spec.scope) === normalized(spec.nonGoals)) invalid('nonGoals', 'scope 与 nonGoals 不能相同')
    return issues
  }

  // bug / doc / refactor: light specifications with one acceptance list.
  checkShape(lightShape(type), readable, 'spec', issues, editable)
  if (issues.length) return issues
  const all = new Map()
  registerAcceptance(spec.acceptance, 'acceptance', all, issues, editable)
  if (normalized(spec.scope) === normalized(spec.nonGoals)) invalid('nonGoals', 'scope 与 nonGoals 不能相同')
  if (type === 'bug' && normalized(spec.actual) === normalized(spec.expected)) invalid('expected', 'actual 与 expected 不能相同')
  return issues
}

const text = { kind: 'text' }
const bool = value => ({ kind: 'boolean', value })
const array = (items, min = 0) => ({ kind: 'array', items, min })
const object = fields => ({ kind: 'object', fields })
const optional = shape => ({ optional: true, shape })
const acShape = () => object({ id: text, expected: text, verify: text })
const storyShape = () => object({ id: text, as: text, want: text, so: text })
const featureShape = () => object({ id: text, title: text, description: text })
const scenarioShape = () => object({
  id: text, title: text, priority: text, story: text, features: array(text, 1), given: text, when: text, then: text,
  acceptance: array(acShape(), 1)
})
const legacyScenarioShape = () => object({
  id: text, priority: text, scenario: text, rationale: text, test: text, acceptance: array(acShape(), 1)
})
const uiBranch = value => {
  if (value?.applicable === false) return { applicable: bool(false), reason: text }
  return {
    applicable: bool(true), interaction: text, loading: text, empty: text,
    error: text, success: text, responsive: text, accessibility: text
  }
}
const lightShape = type => {
  const common = { version: text, goal: text, scope: text, nonGoals: text, acceptance: array(acShape(), 1) }
  if (type === 'bug') return object({ ...common, reproduce: text, actual: text, expected: text })
  if (type === 'doc') return object({ ...common, audience: text, information: text })
  return object({ ...common, invariants: text, regression: text })
}
const researchShape = () => object({ version: text, goal: text, scope: text, nonGoals: text, question: text, hypothesis: text, budget: text, stop: text })
function featShape() {
  return object({
    version: text, goal: text, scope: text, nonGoals: text,
    stories: array(storyShape(), 1), scenarios: array(scenarioShape(), 1), features: array(featureShape(), 1),
    rules: optional(text), constraints: optional(text), journey: optional(array(acShape(), 1)),
    ui: uiBranch
  })
}
function featLegacyShape() {
  return object({
    version: text, goal: text, scope: text, nonGoals: text,
    scenarios: array(legacyScenarioShape(), 1),
    rules: optional(text), constraints: optional(text), journey: optional(array(acShape(), 1)),
    ui: uiBranch
  })
}

function validateLegacyFeat(spec, issues, editable) {
  const invalid = (path, message) => {
    editable?.add('spec.' + path)
    issues.push(message)
  }
  const rows = spec.scenarios
  for (const [i, row] of rows.entries()) {
    if (!PRIORITY.test(row.priority)) invalid('scenarios[' + i + '].priority', 'scenarios[' + i + '].priority 必须为 P1 至 P99')
  }
  if (!rows.some(row => row.priority === 'P1')) {
    issues.push('scenarios 缺少 P1 场景')
    rows.forEach((_, i) => editable?.add('spec.scenarios[' + i + '].priority'))
  }
  const all = new Map()
  for (const [i, row] of rows.entries()) {
    registerAcceptance(Array.isArray(row.acceptance) ? row.acceptance : [], 'scenarios[' + i + '].acceptance', all, issues, editable)
    if (normalized(row.scenario) === normalized(row.test)) invalid('scenarios[' + i + '].test', 'scenarios[' + i + '].test 不能复述场景')
    for (const field of ['rules', 'constraints', 'goal']) if (copyOfGlobal(row, spec, field)) {
      issues.push('scenarios[' + i + '] 复制了全局 ' + field + ' 原文，只能引用')
      editable?.add('spec.scenarios[' + i + '].then')
    }
  }
  for (const [i, row] of (spec.journey ?? []).entries()) registerAcceptance([row], 'journey[' + i + ']', all, issues, editable)
  if (missingReason(spec.ui)) invalid('ui.reason', 'ui.reason 须说明为何不涉及界面')
  if (normalized(spec.scope) === normalized(spec.nonGoals)) invalid('nonGoals', 'scope 与 nonGoals 不能相同')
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

export function validateReview(spec, review, type = 'feat') {
  const issues = []
  const rows = acceptanceRows(type, spec)
  if (!rows.length) return ['spec 缺少验收条件']
  for (const row of rows) {
    if (typeof row.expected !== 'string' || typeof row.verify !== 'string') return ['spec 验收条件无效']
  }
  checkShape(object({ coverage: array(object({ id: text, evidence: text }), 1), findings: array(object({ path: text, quote: text, reason: text }), 0) }), review, 'review', issues)
  if (issues.length) return issues

  const ids = new Set()
  for (const row of rows) {
    if (typeof row.id !== 'string' || !AC.test(row.id) || ids.has(row.id)) { issues.push('spec 的验收标识无效或重复'); break }
    ids.add(row.id)
  }
  const coverage = new Set()
  for (const { id } of review.coverage) {
    if (coverage.has(id)) issues.push('coverage 重复 ' + id)
    coverage.add(id)
  }
  if (issues.length) return issues
  for (const id of ids) if (!coverage.has(id)) issues.push('coverage 缺少 ' + id)
  for (const { id, evidence } of review.coverage) {
    const ac = rows.find(row => row.id === id)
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

/* ------------------------------------------------------------------ */
/* Technical Plan: only the development line produces and checks it.   */
/* ------------------------------------------------------------------ */

const planText = (value, max, path, issues) => {
  if (typeof value !== 'string' || !value.trim()) { issues.push(path + ' 缺少可验证内容'); return false }
  if (value.length > max) { issues.push(path + ' 超过 ' + max + ' 字'); return false }
  if (!/[\p{L}\p{N}]/u.test(value) || unresolved.test(normalized(value))) { issues.push(path + ' 为空或占位符'); return false }
  return true
}

export function planTemplate(type, { features = [], acceptance = [] } = {}) {
  const kind = requirementType(type)
  return {
    version: '{{计划版本，如 1}}',
    summary: '{{实现方案摘要}}',
    tasks: [{
      id: 'T1',
      title: '{{可独立交付的任务标题}}',
      goal: '{{任务目标}}',
      dependsOn: [],
      verify: ['{{可执行的本地验证命令或路径}}'],
      features: features.length ? [features[0]] : [],
      acceptance: acceptance.length ? [acceptance[0]] : [],
      technicalReason: '{{仅技术支撑、不对应需求验收时填写理由}}'
    }]
  }
}

function planShapeIssues(plan) {
  const issues = []
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return ['plan 必须是对象']
  const known = new Set(['version', 'summary', 'tasks', 'baseline'])
  for (const key of Object.keys(plan)) if (!known.has(key)) issues.push('plan 含未知字段 ' + String(key).slice(0, 40))
  if (plan.baseline !== undefined && (typeof plan.baseline !== 'object' || plan.baseline === null || Array.isArray(plan.baseline))) issues.push('plan.baseline 必须是对象')
  if (!planText(plan.version, 64, 'plan.version', issues)) { /* reported */ }
  if (!planText(plan.summary, 4000, 'plan.summary', issues)) { /* reported */ }
  if (!Array.isArray(plan.tasks) || plan.tasks.length < 1 || plan.tasks.length > maxItems) {
    issues.push('plan.tasks 必须是含 1 至 ' + maxItems + ' 项的数组')
  }
  return issues
}

const taskName = (task, index) => typeof task?.id === 'string' && task.id.trim() ? task.id.slice(0, 40) : '#' + index

// Deterministic pre-development gate. It reads only observable structure: no
// model opinion, score or verdict can open or close it.
export function validatePlan(type, plan, { features = [], acceptance = [] } = {}) {
  const kind = requirementType(type)
  const issues = planShapeIssues(plan)
  if (issues.length) return issues
  const featureIds = new Set(kind === 'feat' ? features : [])
  const acceptanceIds = new Set(acceptance)
  const ids = new Set()
  const covered = new Set()
  const edges = new Map()
  for (const [index, task] of plan.tasks.entries()) {
    const at = 'tasks[' + index + ']'
    if (!task || typeof task !== 'object' || Array.isArray(task)) { issues.push(at + ' 必须是对象'); continue }
    const name = taskName(task, index)
    if (typeof task.id !== 'string' || !TASK.test(task.id)) issues.push(at + ' 的任务 id 无效：' + name)
    if (ids.has(task.id)) issues.push(at + ' 的任务 id 重复：' + name)
    if (typeof task.id === 'string' && TASK.test(task.id)) ids.add(task.id)
    if (typeof task.title !== 'string' || !task.title.trim() || task.title.length > maxTitle) issues.push(at + ' 的任务标题（' + name + '）无效')
    else if (unresolved.test(normalized(task.title))) issues.push(at + ' 的任务标题（' + name + '）为空或占位符')
    if (!planText(task.goal, maxText, at + ' 的任务目标（' + name + '）', issues)) { /* reported */ }
    if (!Array.isArray(task.dependsOn) || task.dependsOn.some(dep => typeof dep !== 'string')) {
      issues.push(at + ' 的依赖（' + name + '）必须是任务 id 数组')
    } else {
      edges.set(task.id, task.dependsOn)
    }
    if (!Array.isArray(task.verify) || task.verify.length < 1 || task.verify.some(v => typeof v !== 'string' || !v.trim())) {
      issues.push(at + ' 缺少可验证的本地验证路径（' + name + '）')
    }
    if (task.features !== undefined && (!Array.isArray(task.features) || task.features.some(v => typeof v !== 'string'))) {
      issues.push(at + ' 的功能引用（' + name + '）必须是数组')
    }
    if (task.acceptance !== undefined && (!Array.isArray(task.acceptance) || task.acceptance.some(v => typeof v !== 'string'))) {
      issues.push(at + ' 的验收引用（' + name + '）必须是数组')
    }
    if (task.technicalReason !== undefined && typeof task.technicalReason !== 'string') {
      issues.push(at + ' 的技术支撑理由（' + name + '）必须是文本')
    }
    const refs = Array.isArray(task.features) ? [...new Set(task.features)] : []
    for (const ref of refs) {
      if (!featureIds.has(ref)) issues.push(at + ' 引用了不存在的功能标识 ' + String(ref).slice(0, 40) + '（' + name + '）')
    }
    const acs = Array.isArray(task.acceptance) ? [...new Set(task.acceptance)] : []
    for (const ref of acs) {
      if (!acceptanceIds.has(ref)) issues.push(at + ' 引用了不存在的验收标识 ' + String(ref).slice(0, 40) + '（' + name + '）')
      else covered.add(ref)
    }
    const reasoned = typeof task.technicalReason === 'string' && task.technicalReason.trim().length > 0
    if (!acs.length && !reasoned) issues.push(at + ' 的任务（' + name + '）既没有关联验收标识，也没有技术支撑理由')
  }
  for (const id of acceptanceIds) {
    if (!covered.has(id)) issues.push('需求验收 ' + id + ' 没有被任何任务覆盖')
  }
  for (const [id, deps] of edges) {
    for (const dep of deps) {
      if (dep === id) issues.push('任务 ' + id + ' 依赖自身形成环')
      else if (!ids.has(dep)) issues.push('任务 ' + id + ' 依赖了不存在的任务 ' + String(dep).slice(0, 40))
    }
  }
  const state = new Map()
  const stack = []
  const cycle = []
  function visit(id) {
    if (state.get(id) === 2) return false
    if (state.get(id) === 1) {
      const start = stack.indexOf(id)
      cycle.push([...stack.slice(start), id])
      return true
    }
    state.set(id, 1)
    stack.push(id)
    for (const dep of edges.get(id) ?? []) if (ids.has(dep) && visit(dep)) { stack.pop(); return true }
    stack.pop()
    state.set(id, 2)
    return false
  }
  for (const id of ids) if (visit(id)) break
  if (cycle.length) issues.push('任务依赖成环：' + [...new Set(cycle[0])].join(' → '))
  return issues
}

// The gate record is structural evidence only: no score, grade or verdict.
export function planGate(type, plan, basis) {
  const errors = validatePlan(type, plan, basis)
  return { ok: errors.length === 0, errors }
}

/* ------------------------------------------------------------------ */
/* Delivery evidence: task-local, integration and requirement level.   */
/* ------------------------------------------------------------------ */

export function validateEvidence(evidence, { acceptance = [] } = {}) {
  const issues = []
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return ['证据必须是对象']
  const rows = evidence.acceptance
  if (!Array.isArray(rows)) {
    for (const id of acceptance) issues.push('缺少需求级验收证据：' + id)
    return issues
  }
  const seen = new Set()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string') { issues.push('需求级验收证据格式无效'); continue }
    if (!acceptance.includes(row.id)) { issues.push('需求级验收证据引用了未知验收 ' + row.id.slice(0, 40)); continue }
    if (seen.has(row.id)) issues.push('需求级验收证据重复：' + row.id)
    seen.add(row.id)
    if (row.result !== 'pass') issues.push('需求验收 ' + row.id + ' 未通过：' + String(row.result ?? 'unknown').slice(0, 40))
    if (typeof row.summary !== 'string' || !row.summary.trim()) issues.push('需求验收 ' + row.id + ' 缺少证据摘要')
  }
  for (const id of acceptance) if (!seen.has(id)) issues.push('缺少需求级验收证据：' + id)
  return issues
}

// The baseline a Technical Plan and its evidence are bound to.
export function planBinding(type, spec, digest, revision, extra = {}) {
  return {
    specVersion: String(SPEC_VERSION),
    specDigest: digest,
    issueRevision: revision ?? null,
    type,
    features: requirementType(type) === 'feat' && Array.isArray(spec?.features) ? spec.features.map(row => row.id) : [],
    acceptance: acceptedIds(type, spec),
    ...extra
  }
}

// A plan generated for the bound baseline must match it exactly.
export function planBaseline(type, plan, basis = {}) {
  const issues = []
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || typeof plan.baseline !== 'object' || !plan.baseline)
    return ['计划未绑定需求基线']
  const kind = requirementType(type)
  if (plan.baseline.specDigest !== basis.specDigest) issues.push('计划基准摘要已过期')
  if (String(plan.baseline.specVersion) !== String(SPEC_VERSION)) issues.push('计划基准版本已过期')
  if (basis.issueRevision && typeof basis.issueRevision === 'string' && plan.baseline.issueRevision !== basis.issueRevision)
    issues.push('Issue revision 已变化，旧计划过期')
  if (basis.acceptance && JSON.stringify([...(plan.baseline.acceptance ?? [])].sort()) !== JSON.stringify([...basis.acceptance].sort()))
    issues.push('计划基准的验收标识与当前规格不一致')
  if (kind === 'feat' && basis.features && JSON.stringify([...(plan.baseline.features ?? [])].sort()) !== JSON.stringify([...basis.features].sort()))
    issues.push('计划基准的功能标识与当前规格不一致')
  return issues
}

// Prompt for the development-line Technical Planner. It never rewrites the
// Product Spec; it returns a plan bound to the digest, features and acceptance.
export function planPrompt(type) {
  const kind = requirementType(type)
  const intro = '开发线技术计划（Technical Plan）。本阶段只读，禁止修改文件、代签或裁定门禁。只输出一个 JSON 对象，不加 Markdown、前后说明或额外字段。'
  const example = planTemplate(kind, { features: kind === 'feat' ? ['F1'] : [], acceptance: ['AC1'] })
  return [
    intro,
    '把已发布的需求规格拆成可独立交付、可验证的任务。任务编号 T1 至 T999，各自唯一。每个任务写清 title、goal、dependsOn、verify（可执行的本地验证命令或路径），并至少关联 acceptance 或写明 technicalReason（仅技术支撑时）。',
    'acceptance 只能引用需求中的验收标识，features 只能引用功能标识；所有需求验收都必须被某个任务覆盖，依赖不得成环。不得改写目标、范围或验收条件，不得回写 Issue 正文。',
    '只返回 ' + JSON.stringify(example) + '。'
  ].join('\n')
}

export function specPrompt(phase, type) {
  const name = requirementType(type)
  const intro = '需求类型 ' + name + '。本阶段只读，禁止修改文件、代签或裁定门禁。只输出一个 JSON 对象，不加 Markdown、前后说明或额外字段。总输出不得超过 128 KiB。'
  const limits = '每个文本字段最多 ' + maxText + ' 字，每个数组最多 ' + maxItems + ' 项。'
  if (phase === 'spec-check') return [
    intro,
    '独立审查规格的结构、完整性与准确性。逐项核对范围、验收覆盖、可复验性、边界条件、矛盾和依据，检查适用的 UX 和 UI 要求。禁止输出 verdict 或评分。',
    '输出格式 ' + JSON.stringify(reviewTemplate),
    'coverage 须为每条验收条件恰好列一项，id 原样照录，evidence 逐字摘录该条 expected 或 verify 的完整内容或至少四个字符，不能概括或跨条引用。',
    'findings 仅作建议，无问题时为 []。path 从规格根字段起，数组下标从 0 起，quote 必须逐字摘录该字段。' + limits
  ].join('\n')

  if (phase === 'tech') throw Error('需求线不再生成实施任务，技术计划由开发线的 Technical Planner 产出')

  const outcome = specTemplate(name)
  let action
  switch (phase) {
    case 'spec':
      action = '仅起草一次。依据工单及适用资料，描述用户需要什么、为何需要及如何验收。只输出规格对象本身。影响范围、权限或验证且无法确定的决策用“待澄清”标记，不代用户作答。不要生成技术任务。'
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
    '替换占位符，按本轮结构返回必填字段。' + limits + '数组不能为空。验收 ID 用 AC1 至 AC999，全规格唯一。功能 ID 用 F1 至 F99，用户故事用 US1 至 US999，场景用 SC1 至 SC999。',
    phase === 'spec-fix'
      ? '只修正校验指出的问题，保持未受影响的验收条件、功能与场景引用。'
      : '只定义交付结果、验收条件与范围，不生成实施任务；实施任务由开发线的 Technical Planner 产出。',
    phase === 'clarify' ? '完成时的输出结构 ' + JSON.stringify({ spec: outcome }) : '规格结构 ' + JSON.stringify(outcome),
    ...(name === 'feat' ? [
      '每个场景紧邻列出本场景的验收条件；跨场景规则、非功能约束、整体旅程验收和非目标各在全篇统一位置写一次，场景只能引用不能复制原文。简单需求可只保留一个场景，并省略可选章节。',
      '有 UI 时填写全部界面字段。无 UI 时将整个 ui 字段值替换为 ' + JSON.stringify(noUI) + '，说明具体原因。'
    ] : []),
    ...(name === 'research' ? [
      'research 须写清研究问题、可验证假设、投入预算（可只写时间上限）和停止条件四项。假设可写待比较的几种解释，或注明属于探索性并说明理由。'
    ] : []),
    ...(name === 'refactor' ? ['refactor 轻量规格须写明不变量与回归范围。'] : []),
    ...(name === 'bug' ? ['bug 轻量规格须写明复现条件、预期表现、实际表现与回归验收。'] : []),
    ...(name === 'doc' ? ['doc 规格须写明读者与信息需求。'] : [])
  ].join('\n')
}
