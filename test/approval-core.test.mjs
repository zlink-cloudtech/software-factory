import test from 'node:test'
import assert from 'node:assert/strict'
import {
  approvalAdvice,approvalKeyName,approvalKeyNames,approvalPolicy,captureApprovalKeys,
  isSafeApprovalModel,withoutApprovalKeys
} from '../src/approval.mjs'
import {systemOneAdvice} from '../src/system-one.mjs'

const decisions = {provider:'decisionsApi',model:'typesafe/jev-1.13'}
const system = {provider:'systemOne',model:'jev'}
const summary = {
  lines:9,files:1,binary:false,highRiskPath:false,largeChange:false,
  explicitHuman:true,checksPassed:true,manualMode:true
}
const fixtures = {DECISIONS_API_KEY:'private-decisions',SYSTEM_ONE_API_KEY:'private-system'}
const actual = 'Typesafe/Jev 1.14 (preview)'
const result = (model = actual) => ({model,answers:{escalate:{type:'noul',noul:0.25}}})
const envelope = model => ({code:0,data:{result:result(model)}})
const json = value => new Response(JSON.stringify(value))

test.beforeEach(t => {
  const env = process.env
  process.env = {...fixtures}
  t.after(() => { process.env = env })
  t.mock.method(globalThis,'fetch',async () => { throw Error('unexpected network request') })
})

test('policy accepts only explicit registered providers and fixed settings',async () => {
  assert.deepEqual(approvalPolicy({approval:decisions}),{...decisions,auto:false})
  for (const provider of ['__proto__','constructor','./adapter.mjs',['decisionsApi'],null]) {
    assert.throws(() => approvalPolicy({approval:{...decisions,provider}}),/approval/)
    assert.throws(() => approvalKeyName(provider))
  }
  for (const extra of [{url:'https://example.invalid'},{keyEnv:'SYSTEM_ONE_API_KEY'},{auto:1}])
    await assert.rejects(approvalAdvice({...decisions,...extra},summary),/approval/)
  await assert.rejects(systemOneAdvice(decisions,summary),/systemOne/)
  await assert.rejects(approvalAdvice(decisions,{...summary,path:'private-code'}),/摘要/)
  process.env.FACTORY_WORKER = ''
  await assert.rejects(approvalAdvice(decisions,summary),/工作进程/)
  assert.equal(fetch.mock.callCount(),0)
})

test('each endpoint gets its own credential and a minimal body, preserving the actual model',async () => {
  for (const [policy,endpoint,reply] of [
    [decisions,'https://decisions-api.dev/v1/systemone',envelope()],
    [system,'https://system-one.dev/v1/systemone',result()]
  ]) {
    fetch.mock.mockImplementation(async () => json(reply))
    assert.deepEqual(await approvalAdvice(policy,summary),{model:actual,probability:0.25})
    const [url,init] = fetch.mock.calls.at(-1).arguments
    assert.equal(url,endpoint)
    assert.equal(init.method,'POST')
    assert.equal(init.redirect,'error')
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(init.headers.authorization,'Bearer ' + fixtures[approvalKeyName(policy.provider)])
    assert.doesNotMatch(init.body,/private-/)
    const {questions,...sent} = JSON.parse(init.body)
    assert.equal(questions.escalate.type,'noul')
    assert.deepEqual(sent,{model:policy.model,state:summary})
  }
})

test('invalid or absent credentials never fall back to another provider',async () => {
  for (const [policy,name] of [[decisions,'DECISIONS_API_KEY'],[system,'SYSTEM_ONE_API_KEY']]) {
    assert.equal(approvalKeyName(policy.provider),name)
    process.env[name] = 'private-bad\nheader'
    await assert.rejects(approvalAdvice(policy,summary),new RegExp(name))
    delete process.env[name]
    await assert.rejects(approvalAdvice(policy,summary),new RegExp(name))
    process.env[name] = fixtures[name]
  }
  assert.equal(fetch.mock.callCount(),0)
})

test('errors, reflected credentials and invalid responses stay out of advice',async () => {
  for (const key of Object.values(fixtures)) {
    assert.equal(isSafeApprovalModel('model/'+key),false)
    await assert.rejects(approvalAdvice({...decisions,model:key},summary),/approval/)
  }
  assert.equal(fetch.mock.callCount(),0)
  for (const model of [' bad','bad ','x'.repeat(129)]) assert.equal(isSafeApprovalModel(model),false)
  const replies = [
    () => { throw Error('private-transport') },
    () => new Response('private-redirect',{status:302}),
    () => json({...envelope(),padding:'x'.repeat(65536)}),
    () => json({...envelope(),code:1,message:'private-error'}),
    () => json(result()),
    () => json({code:0,result:result()}),
    () => json([envelope()]),
    () => json(null),
    () => json(JSON.stringify(envelope())),
    ...['  ','bad\nname','bad\u2028name','x'.repeat(129),'Bearer private-token',
      'sk-1234567890abcdef','model token=private',...Object.values(fixtures)].map(model => () => json(envelope(model)))
  ]
  for (const reply of replies) {
    fetch.mock.mockImplementation(reply)
    await assert.rejects(approvalAdvice(decisions,summary),error =>
      error.message === '审批建议服务暂不可用或响应无效' && !error.cause)
  }
  assert.equal(fetch.mock.callCount(),replies.length)
})

test('CLI captures all registered keys once and strips case variants from child environments',async () => {
  assert.ok(Object.isFrozen(approvalKeyNames))
  for (const name of Object.keys(fixtures)) assert.ok(approvalKeyNames.includes(name))
  delete process.env.SYSTEM_ONE_API_KEY
  process.env.System_One_Api_Key = 'private-alternate'
  process.env.decisions_api_key = 'private-alternate'
  process.env.KEEP = 'keep'
  assert.deepEqual(withoutApprovalKeys(process.env),{KEEP:'keep'})
  captureApprovalKeys()
  assert.deepEqual(process.env,{KEEP:'keep'})
  Object.assign(process.env,{SYSTEM_ONE_API_KEY:'private-late',DECISIONS_API_KEY:'private-late'})
  await assert.rejects(approvalAdvice(system,summary),/SYSTEM_ONE_API_KEY/)
  fetch.mock.mockImplementation(async () => json(envelope()))
  await approvalAdvice(decisions,summary)
  assert.equal(fetch.mock.calls[0].arguments[1].headers.authorization,'Bearer ' + fixtures.DECISIONS_API_KEY)
  assert.equal(isSafeApprovalModel(actual),true)
  assert.equal(isSafeApprovalModel(fixtures.DECISIONS_API_KEY),false)
  assert.equal(isSafeApprovalModel('private-alternate'),false)
})
