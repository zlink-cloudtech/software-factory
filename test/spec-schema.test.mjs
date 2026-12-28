import assert from 'node:assert/strict'
import test from 'node:test'
import { planningEntry, requirementType, specPrompt, specTemplate, validateEvidence, validatePlan, validateReview, validateSpec } from '../src/spec-schema.mjs'
import { exampleSpec, multiScenarioSpec, simpleSpec } from './spec-examples.mjs'

const types = ['feat', 'bug', 'doc', 'refactor', 'research']

test('requirement type defaults only when omitted and rejects non-string keys', () => {
  assert.equal(requirementType(), 'feat')
  for (const kind of ['skill', 'readme', 'mcp']) assert.equal(requirementType(undefined, kind), 'doc')
  for (const type of types) assert.equal(requirementType(type, 'readme'), type)
  for (const bad of ['', 'feat ', 'constructor', '__proto__', null, false, ['feat'], { toString: null }]) {
    assert.throws(() => requirementType(bad), /需求类型/)
    assert.throws(() => specTemplate(bad), /需求类型/)
    assert.throws(() => specPrompt('spec', bad), /需求类型/)
    assert.ok(validateSpec(bad, exampleSpec()).length)
  }
})

test('entry defaults follow the type table and restrict feat and research to product', () => {
  for (const [type, entry] of [['feat', 'product'], ['doc', 'product'], ['bug', 'technical'], ['refactor', 'technical'], ['research', 'product']])
    assert.equal(planningEntry(type), entry)
  assert.equal(planningEntry('bug', 'product'), 'product')
  assert.equal(planningEntry('doc', 'technical'), 'technical')
  for (const [type, entry] of [['feat', 'technical'], ['research', 'technical']])
    assert.throws(() => planningEntry(type, entry))
})

test('each type has a fresh, non-passing template and requires every declared field', () => {
  for (const type of types) {
    const template = specTemplate(type)
    assert.ok(validateSpec(type, template).length)
    template.goal = 'mutated'
    assert.notEqual(specTemplate(type).goal, 'mutated')
    const spec = exampleSpec(type)
    assert.deepEqual(validateSpec(type, spec), [])
    const optional = type === 'feat' ? ['rules', 'constraints', 'journey'] : []
    for (const key of Object.keys(spec)) {
      if (optional.includes(key)) continue
      const copy = { ...spec }
      delete copy[key]
      assert.ok(validateSpec(type, copy).length, key)
    }
    // Optional sections may be omitted entirely, but never filled with filler.
    if (type === 'feat') for (const key of optional) {
      const copy = { ...spec }
      delete copy[key]
      assert.deepEqual(validateSpec(type, copy), [], key)
    }
    assert.ok(validateSpec(type, { ...spec, verdict: 'PASS' }).length)
  }
})

test('multi-scenario, single-scenario and shared feature spec are valid', () => {
  assert.deepEqual(validateSpec('feat', multiScenarioSpec()), [])
  assert.deepEqual(validateSpec('feat', simpleSpec()), [])
})

test('acceptance rows are global and unique, and feature references may not dangle', () => {
  const shared = multiScenarioSpec()
  assert.deepEqual(validateSpec('feat', shared), [])
  // AC1 is referenced by SC1 and AC3 is owned by SC2 while the reused F1
  // appears only once in the features list.
  const copied = multiScenarioSpec()
  copied.scenarios[1].then = copied.rules
  const copyIssues = validateSpec('feat', copied)
  assert.ok(copyIssues.some(issue => /rules/.test(issue)), JSON.stringify(copyIssues))
  const dangling = multiScenarioSpec()
  dangling.scenarios[0].features = ['F9']
  assert.ok(validateSpec('feat', dangling).some(issue => /F9/.test(issue)))
  const duplicate = multiScenarioSpec()
  duplicate.scenarios[1].acceptance[0].id = 'AC1'
  assert.ok(validateSpec('feat', duplicate).some(issue => /重复/.test(issue)))
})

test('scattering acceptance at the end of the document is rejected', () => {
  const spec = simpleSpec()
  spec.acceptance = spec.scenarios[0].acceptance
  delete spec.scenarios[0].acceptance
  assert.ok(validateSpec('feat', spec).length)
})

test('light types require their own essential fields by name', () => {
  const refactor = { ...exampleSpec('refactor') }
  delete refactor.invariants
  assert.ok(validateSpec('refactor', refactor).some(issue => /invariants/.test(issue)))
  const bug = { ...exampleSpec('bug') }
  delete bug.reproduce
  assert.ok(validateSpec('bug', bug).some(issue => /reproduce/.test(issue)))
  const bug2 = { ...exampleSpec('bug') }
  delete bug2.acceptance
  assert.ok(validateSpec('bug', bug2).some(issue => /acceptance/.test(issue)))
  const doc = { ...exampleSpec('doc') }
  delete doc.audience
  assert.ok(validateSpec('doc', doc).some(issue => /audience/.test(issue)))
})

test('research requires question, testable hypothesis, budget and stop condition', () => {
  const spec = exampleSpec('research')
  assert.deepEqual(validateSpec('research', spec), [])
  const exploratory = { ...exampleSpec('research'), hypothesis: '可以离线完成；或者必须联网校验库存' }
  assert.deepEqual(validateSpec('research', exploratory), [])
  const budgetOnlyTime = { ...exampleSpec('research'), budget: '3 天时间上限' }
  assert.deepEqual(validateSpec('research', budgetOnlyTime), [])
  for (const field of ['question', 'hypothesis', 'budget', 'stop']) {
    const copy = { ...exampleSpec('research') }
    delete copy[field]
    assert.ok(validateSpec('research', copy).some(issue => issue.includes(field)), field)
  }
})

test('untrusted JSON, nested placeholders, excess input and contradictions produce diagnostics', () => {
  const spec = exampleSpec('bug')
  assert.deepEqual(validateSpec('bug', { ...spec, reproduce: '提交草稿后等待定时器触发' }), [])
  for (const value of [null, undefined, '', [], 1, true, { toString: null }, Object.create(spec)]) {
    assert.ok(validateSpec('bug', value).length)
    assert.ok(validateReview(value, value).length)
  }
  for (const verify of ['...', 'N/A', '占位', '<填入描述>', '  ', '❓', '[NEEDS CLARIFICATION: who?]', '核对 TBD', '等待澄清权限',
    'ＴＯＤＯ', 'T\u200bBD', '\0test', 'a'.repeat(2001), ['text'], { toString: null }, spec.acceptance[0].expected]) {
    const acceptance = [{ ...spec.acceptance[0], verify }]
    assert.ok(validateSpec('bug', { ...spec, acceptance }).length)
  }
  for (const patch of [
    { acceptance: [false] }, { actual: spec.expected },
    { nonGoals: spec.scope + ' ' }, JSON.parse('{"__proto__":true}')
  ]) assert.ok(validateSpec('bug', { ...spec, ...patch }).length)
})

test('features require measurable results, testable priority, recovery and an explicit UI branch', () => {
  const spec = exampleSpec()
  const ui = {
    applicable: true, interaction: '点击提交', loading: '禁用提交', empty: '空列表提示创建订单',
    error: '提示重试', success: '显示订单状态', responsive: '窄屏单列', accessibility: '键盘可提交'
  }
  assert.deepEqual(validateSpec('feat', { ...spec, ui }), [])
  for (const key of Object.keys(ui)) {
    const partial = { ...ui }
    delete partial[key]
    assert.ok(validateSpec('feat', { ...spec, ui: partial }).length, key)
  }
  for (const patch of [
    { ui: { applicable: false } }, { ui: { applicable: false, reason: '无 UI' } }, { ui: { ...ui, ...spec.ui } },
    { ui: { ...ui, reason: '仅服务端' } }, { ui: { ...spec.ui, applicable: 'false' } },
    { scenarios: [{ ...spec.scenarios[0], priority: 'high' }] }, { scenarios: [] }
  ]) assert.ok(validateSpec('feat', { ...spec, ...patch }).length)
})

test('review binds one verbatim excerpt to each AC and accepts advice without a verdict', () => {
  const spec = multiScenarioSpec()
  const review = {
    coverage: [
      { id: 'AC1', evidence: '订单显示已提交' }, { id: 'AC3', evidence: '审核人看到' }, { id: 'AC2', evidence: '草稿列表' }
    ],
    findings: []
  }
  assert.deepEqual(validateReview(spec, review, 'feat'), [])
  const finding = { path: 'scenarios[0].acceptance[0].verify', quote: '草稿订单', reason: '建议补充多账户验证' }
  assert.deepEqual(validateReview(spec, { ...review, findings: [finding] }, 'feat'), [])
  for (const patch of [
    { coverage: [] }, { coverage: [review.coverage[0]] }, { coverage: [...review.coverage, review.coverage[0]] },
    { coverage: [{ ...review.coverage[1], id: 'AC9' }, review.coverage[0], review.coverage[2]] },
    { findings: [{ ...finding, quote: '其他账户' }] }, { findings: [{ ...finding, path: '__proto__' }] },
    { findings: [{ ...finding, verdict: 'block' }] }, { verdict: 'PASS' }, { score: 100 }
  ]) assert.ok(validateReview(spec, { ...review, ...patch }, 'feat').length)
})

test('the deterministic plan gate reports each structural defect with its location', () => {
  const spec = exampleSpec()
  const basis = { features: ['F1'], acceptance: ['AC1', 'AC2'] }
  const good = {
    version: '1', summary: '实现提交并覆盖验收',
    tasks: [
      { id: 'T1', title: '实现提交', goal: '完成提交', dependsOn: [], verify: ['npm test'], acceptance: ['AC1', 'AC2'], features: ['F1'] }
    ]
  }
  assert.deepEqual(validatePlan('feat', good, basis), [])
  const dangling = { ...good, tasks: [{ ...good.tasks[0], features: ['F9'], acceptance: ['AC1', 'AC2'] }] }
  assert.ok(validatePlan('feat', dangling, basis).some(issue => /F9/.test(issue)))
  const uncovered = { ...good, tasks: [{ ...good.tasks[0], acceptance: ['AC1'] }] }
  assert.ok(validatePlan('feat', uncovered, basis).some(issue => /AC2/.test(issue)))
  const noVerify = { ...good, tasks: [{ ...good.tasks[0], verify: [] }] }
  assert.ok(validatePlan('feat', noVerify, basis).some(issue => /验证/.test(issue)))
  const cyclic = { ...good, tasks: [
    { ...good.tasks[0], id: 'T1', dependsOn: ['T2'] }, { ...good.tasks[0], id: 'T2', dependsOn: ['T1'] }
  ] }
  assert.ok(validatePlan('feat', cyclic, basis).some(issue => /成环/.test(issue) && /T1/.test(issue)))
  const unlinked = { ...good, tasks: [{ ...good.tasks[0], acceptance: [] }] }
  assert.ok(validatePlan('feat', unlinked, basis).some(issue => /AC1/.test(issue)))
  const support = { ...good, tasks: [
    ...good.tasks,
    { id: 'T2', title: '搭建脚手架', goal: '隔离构建', dependsOn: [], verify: ['npm run build'], technicalReason: '基础设施改造' }
  ] }
  assert.deepEqual(validatePlan('feat', support, basis), [])
})

test('the evidence gate blocks missing and failed requirement acceptance', () => {
  const evidence = { acceptance: [
    { id: 'AC1', result: 'pass', summary: '通过' }, { id: 'AC2', result: 'pass', summary: '通过' }
  ] }
  assert.deepEqual(validateEvidence(evidence, { acceptance: ['AC1', 'AC2'] }), [])
  const missing = { acceptance: [{ id: 'AC1', result: 'pass', summary: '通过' }] }
  assert.ok(validateEvidence(missing, { acceptance: ['AC1', 'AC2'] }).some(issue => /AC2/.test(issue)))
  const failed = { acceptance: [...evidence.acceptance, { id: 'AC2', result: 'fail', summary: '失败' }] }
  assert.ok(validateEvidence({ acceptance: failed.acceptance.slice(0, 1).concat({ id: 'AC2', result: 'fail', summary: '失败' }) },
    { acceptance: ['AC1', 'AC2'] }).some(issue => /AC2/.test(issue)))
})

test('each read-only prompt describes just its expected output shape', () => {
  const template = specTemplate('doc')
  const draft = specPrompt('spec', 'doc')
  const clarify = specPrompt('clarify', 'doc')
  const check = specPrompt('spec-check', 'doc')
  const fix = specPrompt('spec-fix', 'doc')
  for (const prompt of [draft, clarify, check, fix]) {
    assert.match(prompt, /只读/)
    assert.match(prompt, /JSON/)
    assert.doesNotMatch(prompt, /"tasks"/)
  }
  assert.ok(draft.includes(JSON.stringify(template)))
  assert.match(clarify, /"question".*"options"/)
  assert.match(clarify, /每个列出的路径最多用一次.*没有列表时，所有问题都必须省略 field/)
  assert.ok(clarify.includes(JSON.stringify({ spec: template })))
  assert.match(check, /"coverage".*"findings"/)
  assert.match(check, /禁止输出 verdict/)
  assert.match(fix, /禁止代答/)
  assert.ok(fix.includes(JSON.stringify(template)))
  assert.throws(() => specPrompt('repair', 'doc'), /阶段/)
  assert.throws(() => specPrompt('tech', 'doc'), /技术计划/)
})
