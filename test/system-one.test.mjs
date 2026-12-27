import test from 'node:test'
import assert from 'node:assert/strict'
import {approvalPolicy,captureSystemOneKey,systemOneAdvice} from '../src/system-one.mjs'

const policy = {provider:'systemOne',model:'jev'}
const summary = {
  lines:420,files:3,binary:false,highRiskPath:true,largeChange:true,
  explicitHuman:false,checksPassed:true,manualMode:false
}
const key = 'private-key-fixture'
const data = (noul, model='jev-v2') => ({model,answers:{escalate:{type:'noul',noul}}})
const json = value => new Response(JSON.stringify(value))

function setup(t,fetch) {
  t.mock.method(globalThis,'fetch',fetch)
  for (const name of ['FACTORY_WORKER','FACTORY_ROLE','SYSTEM_ONE_API_KEY']) {
    const old = process.env[name]
    delete process.env[name]
    t.after(() => {
      if (old === undefined) delete process.env[name]
      else process.env[name] = old
    })
  }
  process.env.SYSTEM_ONE_API_KEY = key
}

test('System One is disabled by default and accepts only explicit model settings',() => {
  assert.equal(approvalPolicy({}),null)
  assert.deepEqual(approvalPolicy({approval:policy}),{...policy,auto:false})
  const on = {...policy,auto:true}
  assert.deepEqual(approvalPolicy({approval:on}),on)
  for (const approval of [null,undefined,[],{},Object.create(policy),{...policy,provider:'other'},
    {...policy,apiKey:key},{...policy,endpoint:'https://example.invalid'},
    {...policy,auto:'false'},{...policy,auto:undefined},{...policy,auto:null},
    ...['','  ','unsafe\n','a'.repeat(129),null,false].map(model=>({...policy,model}))])
    assert.throws(() => approvalPolicy({approval}),/approval/)
})

test('summary has a strict primitive allowlist and workers cannot request advice',async t => {
  let calls = 0
  setup(t,() => { calls++ })
  for (const invalid of [null,{},Object.create(summary),{...summary,path:'secret'},
    {...summary,lines:-1},{...summary,files:0},{...summary,binary:true},
    {...summary,checksPassed:'yes'},{...summary,manualMode:1},{...summary,files:Number.MAX_VALUE}])
    await assert.rejects(systemOneAdvice(policy,invalid),/摘要/)
  for (const name of ['FACTORY_WORKER','FACTORY_ROLE']) {
    process.env[name] = ''
    await assert.rejects(systemOneAdvice(policy,summary),/工作进程/)
    delete process.env[name]
  }
  delete process.env.SYSTEM_ONE_API_KEY
  await assert.rejects(systemOneAdvice(policy,summary),/SYSTEM_ONE_API_KEY/)
  assert.equal(calls,0)
})

test('typed probability uses a fixed destination and never sends ticket text or credentials in the body',async t => {
  const binary = {...summary,binary:true,lines:null}
  const requests = []
  setup(t,async (url,init) => {
    requests.push({url,...init})
    return json({...data([0,.43,1][requests.length-1]),extra:'ignore me'})
  })
  for (const probability of [0,.43,1]) {
    assert.deepEqual(await systemOneAdvice(policy,binary),{model:'jev-v2',probability})
    const {url,method,signal,headers,redirect,body} = requests.at(-1)
    assert.equal(url,'https://system-one.dev/v1/systemone')
    assert.equal(method,'POST')
    assert.equal(redirect,'error')
    assert.ok(signal instanceof AbortSignal)
    assert.equal(headers.authorization,'Bearer '+key)
    assert.equal(headers['content-type'],'application/json')
    const sent = JSON.parse(body)
    assert.deepEqual(Object.keys(sent).sort(),['model','questions','state'])
    assert.equal(sent.model,policy.model)
    assert.deepEqual(sent.state,binary)
    assert.equal(sent.questions.escalate.type,'noul')
    assert.ok(sent.questions.escalate.instructions)
    assert.ok(!body.includes(key))
  }
})

test('rejects server, transport, schema and size failures without leaking error details or retrying',async t => {
  const cases = [
    () => new Response(key,{status:429}),
    () => { throw Error(key) },
    () => new Response('{'),
    () => new Response(JSON.stringify(data(.5)),{headers:{'content-length':90000}}),
    () => json({...data(.5),padding:'x'.repeat(66000)}),
    () => json(data(.5,key)),
    () => json(data(.5,'')),
    () => json({model:'jev',answers:{escalate:{type:'choice',noul:.5}}}),
    () => json({model:'jev',answers:{other:{type:'noul',noul:.42}}}),
    ...[-1,1.1,'0.2',null,true,undefined].map(value => () => json(data(value)))
  ]
  let calls = 0
  setup(t,async () => cases[calls++]())
  for (const _ of cases) await assert.rejects(systemOneAdvice(policy,summary),err =>
    err.message === 'System One 暂不可用或响应无效' && !err.cause)
  assert.equal(calls,cases.length)
})

test('CLI captures the key before workers can inherit it',async t => {
  let authorization
  setup(t,async (_,init) => {
    authorization = init.headers.authorization
    return json(data(.9))
  })
  captureSystemOneKey()
  assert.equal(process.env.SYSTEM_ONE_API_KEY,undefined)
  await systemOneAdvice(policy,summary)
  assert.equal(authorization,'Bearer '+key)
})
