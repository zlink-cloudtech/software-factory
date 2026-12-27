import test from 'node:test'
import assert from 'node:assert/strict'
import { approvalAdapters, getApprovalAdapter, createApprovalRegistry } from '../src/adapters/approval/registry.mjs'
import * as systemOne from '../src/adapters/approval/system-one.mjs'
import * as decisionsApi from '../src/adapters/approval/decisions-api.mjs'
import { NOUL_INSTRUCTIONS, MAX_MODEL_LENGTH, buildNoulRequest, parseNoulResponse } from '../src/adapters/approval/noul.mjs'

const noProto = value => Object.getPrototypeOf(value) === null

const state = {
  lines: 420, files: 3, binary: false, highRiskPath: true,
  largeChange: true, explicitHuman: false, checksPassed: true, manualMode: false
}

const root = (noul = 0.07, model = 'jev-1.13') => ({
  model, answers: { escalate: { type: 'noul', noul } }
})
const envelope = (noul = 0.07, model = 'jev-1.13') => ({
  code: 0, data: { result: root(noul, model) }
})

test('registry exposes frozen systemOne and decisionsApi adapters on a null-prototype object', () => {
  assert.ok(noProto(approvalAdapters))
  assert.ok(Object.isFrozen(approvalAdapters))
  for (const [name, expected] of [
    ['systemOne', { endpoint: 'https://system-one.dev/v1/systemone', keyEnv: 'SYSTEM_ONE_API_KEY' }],
    ['decisionsApi', { endpoint: 'https://decisions-api.dev/v1/systemone', keyEnv: 'DECISIONS_API_KEY' }]
  ]) {
    const adapter = approvalAdapters[name]
    assert.ok(Object.isFrozen(adapter))
    assert.deepEqual(Object.keys(adapter).sort(), ['build', 'endpoint', 'keyEnv', 'parse'])
    assert.equal(adapter.endpoint, expected.endpoint)
    assert.equal(adapter.keyEnv, expected.keyEnv)
    assert.equal(typeof adapter.build, 'function')
    assert.equal(typeof adapter.parse, 'function')
  }
})

test('getApprovalAdapter accepts only registered string names', () => {
  assert.equal(getApprovalAdapter('systemOne'), approvalAdapters.systemOne)
  assert.equal(getApprovalAdapter('decisionsApi'), approvalAdapters.decisionsApi)
  for (const provider of [undefined, null, 1, true, {}, [], 'constructor', '__proto__', 'toString',
    'hasOwnProperty', 'unknown', 'SystemOne', 'system-one', ' value ']) {
    assert.throws(() => getApprovalAdapter(provider), /提供方/, JSON.stringify(provider))
  }
  assert.equal(Object.getPrototypeOf(approvalAdapters), null)
})

test('both adapters build the shared Noul request and never include credentials or ticket text', () => {
  const expected = {
    model: 'jev/v2-beta 1.2',
    state,
    questions: { escalate: { type: 'noul', instructions: NOUL_INSTRUCTIONS } }
  }
  for (const adapter of [systemOne, decisionsApi]) {
    assert.deepEqual(adapter.build('jev/v2-beta 1.2', state), expected)
    const sent = JSON.stringify(adapter.build('jev/v2-beta 1.2', state))
    assert.ok(!sent.includes('API_KEY'))
    assert.ok(!sent.includes('private'))
  }
  assert.equal(buildNoulRequest('m', state).questions.escalate.instructions, NOUL_INSTRUCTIONS)
  for (const model of ['', ' ', 'a\nb', 'a\u0000b', 'a\u007fb', ' jev', 'jev ', 'x'.repeat(MAX_MODEL_LENGTH + 1), null, 1]) {
    assert.throws(() => buildNoulRequest(model, state))
  }
})

test('parse accepts the fixed responses and probability boundaries', () => {
  assert.deepEqual(decisionsApi.parse(envelope()), { model: 'jev-1.13', probability: 0.07 })
  assert.deepEqual(systemOne.parse(root()), { model: 'jev-1.13', probability: 0.07 })
  for (const noul of [0, 0.5, 1]) {
    assert.deepEqual(systemOne.parse(root(noul)), { model: 'jev-1.13', probability: noul })
    assert.deepEqual(decisionsApi.parse(envelope(noul)), { model: 'jev-1.13', probability: noul })
  }
  for (const model of ['jev', 'jev/v2:beta', 'jev v2', 'jev-1.2.3', 'Jév 2', 'x'.repeat(MAX_MODEL_LENGTH)]) {
    assert.deepEqual(systemOne.parse({ model, answers: { escalate: { type: 'noul', noul: 0.2 } } }),
      { model, probability: 0.2 })
  }
})

test('parse returns the model from the response, never a requested model', () => {
  assert.deepEqual(systemOne.parse(root(0.7, 'jev-v9')), { model: 'jev-v9', probability: 0.7 })
  assert.deepEqual(decisionsApi.parse(envelope(0.7, 'jev-v9')), { model: 'jev-v9', probability: 0.7 })
})

test('system one rejects malformed, foreign, inherited and invalid-model responses', () => {
  const bad = [
    undefined, null, [], 1, '{}', '', '{"model":"jev","answers":{"escalate":{"type":"noul","noul":0.5}}}',
    envelope(),
    { code: 0, model: 'jev', answers: { escalate: { type: 'noul', noul: 0.5 } } },
    { data: { result: root() }, model: 'jev', answers: root().answers },
    { result: root(), model: 'jev', answers: root().answers },
    { model: 'jev', answers: { escalate: { type: 'noul', noul: -0.01 } } },
    { model: 'jev', answers: { escalate: { type: 'noul', noul: 1.01 } } },
    { model: 'jev', answers: { escalate: { type: 'noul', noul: NaN } } },
    { model: 'jev', answers: { escalate: { type: 'noul', noul: '0.5' } } },
    { model: 'jev', answers: { escalate: { type: 'choice', noul: 0.5 } } },
    { model: 'jev', answers: { other: { type: 'noul', noul: 0.5 } } },
    { model: '', answers: { escalate: { type: 'noul', noul: 0.5 } } },
    { model: ' jev', answers: { escalate: { type: 'noul', noul: 0.5 } } },
    { model: 'jev\nx', answers: { escalate: { type: 'noul', noul: 0.5 } } },
    { model: 'jev\u007f', answers: { escalate: { type: 'noul', noul: 0.5 } } },
    { model: 'x'.repeat(MAX_MODEL_LENGTH + 1), answers: { escalate: { type: 'noul', noul: 0.5 } } },
    { answers: { escalate: { type: 'noul', noul: 0.5 } } },
    { model: 'jev' }
  ]
  for (const json of bad) assert.throws(() => systemOne.parse(json), /无效|响应/)
  assert.throws(() => systemOne.parse(Object.create(root())))
  assert.throws(() => systemOne.parse(Object.create({ model: 'jev' })))
})

test('decisions api requires code 0 and data.result, never the top-level result', () => {
  assert.deepEqual(decisionsApi.parse(envelope()), { model: 'jev-1.13', probability: 0.07 })
  const bad = [
    { code: 1, data: { result: root() } },
    { code: '0', data: { result: root() } },
    { code: null, data: { result: root() } },
    { code: 0, result: root() },
    { code: 0, data: [] },
    { code: 0, data: null },
    { code: 0, data: {} },
    { code: 0, data: { result: [] } },
    root(),
    root().answers,
    root().answers.escalate,
    undefined, null, [], 1, '{}', '',
    '{"code":0,"data":{"result":{"model":"jev","answers":{"escalate":{"type":"noul","noul":0.5}}}}}',
    '{"code":0,"result":{"model":"jev","answers":{"escalate":{"type":"noul","noul":0.5}}}}'
  ]
  for (const json of bad) assert.throws(() => decisionsApi.parse(json), /无效|响应/, JSON.stringify(json))
  for (const noul of [-1, 2, NaN, '0.5', null]) {
    assert.throws(() => decisionsApi.parse(envelope(noul)))
  }
  // Inherited envelope levels are not accepted.
  assert.throws(() => decisionsApi.parse(Object.assign(Object.create({ data: { result: root() } }), { code: 0 })))
  assert.throws(() => decisionsApi.parse({ code: 0, data: Object.create({ result: root() }) }))
  assert.throws(() => decisionsApi.parse({ code: 0, data: { result: Object.create(root()) } }))
})

test('failures never echo payload data and empty responses fail safely', () => {
  const secret = 'PRIVATE-TOKEN-payload'
  const failures = [
    { model: secret, answers: { escalate: { type: 'noul', noul: 9 } } },
    { code: 0, data: { result: { model: secret, answers: { escalate: { type: 'noul', noul: 2 } } } } }
  ]
  for (const json of failures) {
    for (const parse of [systemOne.parse, decisionsApi.parse]) {
      assert.throws(() => parse(json), error =>
        error instanceof Error && !error.message.includes(secret) && error.message.length < 200)
    }
  }
  for (const parse of [systemOne.parse, decisionsApi.parse]) {
    for (const empty of ['', '{}', null, undefined, '[]']) {
      assert.throws(() => parse(empty))
    }
  }
})

test('provider isolation and direct root parser behavior', () => {
  const wrapped = envelope()
  assert.deepEqual(systemOne.parse(root()), { model: 'jev-1.13', probability: 0.07 })
  assert.deepEqual(decisionsApi.parse(wrapped), { model: 'jev-1.13', probability: 0.07 })
  assert.throws(() => systemOne.parse(wrapped))
  assert.throws(() => decisionsApi.parse(root()))
  assert.throws(() => decisionsApi.parse(wrapped.data))
  assert.throws(() => decisionsApi.parse(wrapped.data.result))
  assert.deepEqual(parseNoulResponse(root()), { model: 'jev-1.13', probability: 0.07 })
  for (const value of ['{"model":"jev"}', [], new Date(), new Map()]) {
    assert.throws(() => parseNoulResponse(value))
  }
})

test('registry is deterministic and adapters keep frozen public shape', () => {
  assert.equal(getApprovalAdapter('systemOne').parse(root(0.25)).probability, 0.25)
  assert.equal(getApprovalAdapter('decisionsApi').parse(envelope(0.25)).probability, 0.25)
  assert.throws(() => { approvalAdapters.extra = {} })
})

test('new static providers have distinct credentials and fixed HTTPS endpoints', () => {
  const demo = {endpoint:'https://example.invalid/v2', keyEnv:'DEMO_API_KEY',
    build:model=>({model}), parse:body=>({model:body.version,probability:body.score})}
  const entries = [['decisionsApi',decisionsApi],['demo',demo]]
  for (const name of [['demo'], 'constructor', '__proto__', 'bad name', 1])
    assert.throws(()=>createApprovalRegistry([[name,demo]]))
  const registry = createApprovalRegistry(entries)
  assert.deepEqual(registry.demo.parse({version:'v2',score:0.5}),{model:'v2',probability:0.5})
  assert.throws(()=>createApprovalRegistry([...entries,['demo',demo]]))
  for (const invalid of [{keyEnv:'DECISIONS_API_KEY'}, {keyEnv:'PATH'}, {build:null}, {parse:false},
    {endpoint:'http://example.invalid'}, {endpoint:'https://user@example.invalid/v1'}]) {
    assert.throws(()=>createApprovalRegistry([entries[0],['demo',{...demo,...invalid}]]))
  }
})

test('Decisions preserves the reported version and rejects ambiguous envelopes', () => {
  const actual = 'typesafe/jev-1.13-20260917'
  const reply = envelope(0.06,actual)
  assert.deepEqual(decisionsApi.parse(reply),{model:actual,probability:0.06})
  for (const extra of [root(),{result:root()}])
    assert.throws(()=>decisionsApi.parse({...reply,...extra}))
  for (const value of ['bad\u0085value','bad\u200bvalue'])
    assert.throws(()=>decisionsApi.parse(envelope(0.1,value)))
})
