import assert from 'node:assert/strict'
import test from 'node:test'
import { requirementType, specPrompt, specTemplate, validateReview, validateSpec } from '../src/spec-schema.mjs'
import { exampleSpec } from './spec-examples.mjs'

const types = ['feat', 'bug', 'doc', 'refactor']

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

test('each type has a fresh, non-passing template and requires every declared field', () => {
  for (const type of types) {
    const template = specTemplate(type)
    assert.ok(validateSpec(type, template).length)
    template.acceptance[0].expected = 'mutated'
    assert.notEqual(specTemplate(type).acceptance[0].expected, 'mutated')
    const spec = exampleSpec(type)
    assert.deepEqual(validateSpec(type, spec), [])
    for (const key of Object.keys(spec)) {
      const copy = { ...spec }
      delete copy[key]
      assert.ok(validateSpec(type, copy).length, key)
    }
    assert.ok(validateSpec(type, { ...spec, verdict: 'PASS' }).length)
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
    { tasks: new Array(65).fill(spec.tasks[0]) }, { tasks: [null] }, { acceptance: [false] },
    { tasks: [{ ...spec.tasks[0], constructor: 'bad' }] }, { actual: spec.expected },
    { nonGoals: spec.scope + ' ' }, JSON.parse('{"__proto__":true}')
  ]) assert.ok(validateSpec('bug', { ...spec, ...patch }).length)
})

test('task and acceptance IDs are unique, referenced and allow many-to-many coverage', () => {
  const spec = exampleSpec('doc')
  const task = spec.tasks[0]
  const ac = spec.acceptance[0]
  const next = { id: 'AC2', expected: '列出权限要求', verify: '在未登录时执行示例' }
  const both = { ...task, acceptance: ['AC1', 'AC2'] }
  assert.deepEqual(validateSpec('doc', {
    ...spec, tasks: [both, { id: 'T2', title: '说明权限', acceptance: ['AC2'] }], acceptance: [ac, next]
  }), [])
  for (const patch of [
    { tasks: [] }, { tasks: [task, task] }, { tasks: [{ ...task, id: 'T0' }] },
    { tasks: [{ ...task, acceptance: [] }] }, { tasks: [{ ...task, acceptance: ['AC1', 'AC1'] }] },
    { tasks: [both] }, { acceptance: [ac, next] }, { acceptance: [ac, ac] }, { acceptance: [] },
    { tasks: [{ ...task, acceptance: ['1'] }], acceptance: [{ ...ac, id: '1' }] }
  ]) assert.ok(validateSpec('doc', { ...spec, ...patch }).length)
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
    { metrics: '尽量快' }, { ux: { journey: '点击提交' } }, { scenarios: [] },
    { scenarios: [{ ...spec.scenarios[0], priority: 'high' }] }, { scenarios: [{ ...spec.scenarios[0], test: '' }] },
    { ui: { applicable: false } }, { ui: { applicable: false, reason: '无 UI' } }, { ui: { ...ui, ...spec.ui } },
    { ui: { ...ui, reason: '仅服务端' } }, { ui: { ...spec.ui, applicable: 'false' } }
  ]) assert.ok(validateSpec('feat', { ...spec, ...patch }).length)
})

test('review binds one verbatim excerpt to each AC and accepts advice without a verdict', () => {
  const spec = exampleSpec()
  spec.acceptance.push({ id: 'AC2', expected: '禁止越权提交', verify: '使用其他账户提交草稿' })
  spec.tasks[0].acceptance.push('AC2')
  const first = { id: 'AC1', evidence: '显示已提交' }
  const second = { id: 'AC2', evidence: '其他账户' }
  const review = { coverage: [second, first], findings: [] }
  const finding = { path: 'acceptance[0].verify', quote: '一笔草稿', reason: '建议补充多账户验证' }
  assert.deepEqual(validateReview(spec, review), [])
  assert.deepEqual(validateReview(spec, { ...review, findings: [finding] }), [])
  for (const patch of [
    { coverage: [] }, { coverage: [first] }, { coverage: [first, first, second] },
    { coverage: [first, { ...second, id: 'AC3' }] }, { coverage: [first, { ...second, evidence: first.evidence }] },
    { coverage: [first, { ...second, evidence: '  ' }] }, { coverage: [first, { ...second, score: 1 }] },
    { findings: [{ ...finding, quote: '其他账户' }] }, { findings: [{ ...finding, path: '__proto__' }] },
    { findings: [{ ...finding, verdict: 'block' }] }, { verdict: 'PASS' }, { score: 100 }
  ]) assert.ok(validateReview(spec, { ...review, ...patch }).length)
})

test('each read-only prompt describes just its expected output shape', () => {
  const {tasks,...template} = specTemplate('doc')
  assert.ok(specPrompt('tech','doc').includes(JSON.stringify({tasks})))
  const draft = specPrompt('spec', 'doc')
  const clarify = specPrompt('clarify', 'doc')
  const check = specPrompt('spec-check', 'doc')
  const fix = specPrompt('spec-fix', 'doc')
  for (const prompt of [draft, clarify, check, fix]) {
    assert.match(prompt, /只读/)
    assert.match(prompt, /JSON/)
  }
  assert.ok(draft.includes(JSON.stringify(template)))
  assert.match(clarify, /"question".*"options"/)
  assert.match(clarify, /每个列出的路径最多用一次.*没有列表时，所有问题都必须省略 field/)
  assert.ok(clarify.includes(JSON.stringify({ spec: template })))
  assert.match(check, /"coverage".*"findings"/)
  assert.match(check, /禁止输出 verdict/)
  assert.match(fix, /禁止代答/)
  assert.ok(fix.includes(JSON.stringify({...template,tasks})))
  assert.throws(() => specPrompt('repair', 'doc'), /阶段/)
})
