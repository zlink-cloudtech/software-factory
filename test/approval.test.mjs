import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync,existsSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {advise,decide,enqueue,run,status} from '../src/engine.mjs'
import { specReply } from './worker-fixture.mjs'
import {createInvoker} from '../src/invoke.mjs'

const cli = fileURLToPath(new URL('../bin/factory.mjs',import.meta.url))
const offline = ['--import','data:text/javascript,'+encodeURIComponent('globalThis.fetch = () => process.exit(10)')]
const noKeys = 'if (process.env.SYSTEM_ONE_API_KEY || process.env.DECISIONS_API_KEY) process.exit(1); '
const config = {
  issues:{provider:'none'},baseBranch:'main',approval:{provider:'systemOne',model:'jev',auto:true},
  checkEnv:['SYSTEM_ONE_API_KEY','DECISIONS_API_KEY'],
  check:[process.execPath,'-e',noKeys+'console.log("private-check")'],
  merge:{humanPaths:['private-path'],maxDiffLines:0}
}
const decisions = {...config,approval:{provider:'decisionsApi',model:'typesafe/jev-1.13',auto:false}}
const response = {code:0,data:{result:{model:'typesafe/jev 1.13.5',answers:{escalate:{type:'noul',noul:0.43}}}}}
const ticket = {id:'PRIVATE-1',title:'private-title',body:'private-body',needsHuman:true}
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const worker = task => {
  const {role,cwd} = task
  if (role === 'build') writeFileSync(join(cwd,'private-path'),'private-code\n')
  return specReply(task) ?? {text:'private-review MERGE'}
}
const success = probability => new Response(JSON.stringify({
  model:'jev-v1',answers:{escalate:{type:'noul',noul:probability}}
}),{headers:{'content-type':'application/json'}})

function repo(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'factory-advice-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  git(root,'init','-b','main')
  for (const [key,value] of Object.entries({
    'user.name':'Factory test','user.email':'test@example.invalid','commit.gpgsign':'false','core.hooksPath':'/dev/null'
  })) git(root,'config',key,value)
  mkdirSync(join(root,'.factory/state'),{recursive:true}) // Legacy file-backed evidence.
  writeFileSync(join(root,'.gitignore'),'.factory/\n')
  git(root,'add','.')
  git(root,'commit','-m','seed')
  enqueue(root,ticket)
  const out = join(root,'.factory/state/runs',ticket.id,'1')
  return {root,out,file:join(out,'approval-advice.json')}
}

// Disposable fixtures only. Guard every fetch, including unexpected ones.
test.beforeEach(t=>{
  for (const key of ['FACTORY_WORKER','FACTORY_ROLE','SYSTEM_ONE_API_KEY','DECISIONS_API_KEY']) {
    const old = process.env[key]
    delete process.env[key]
    t.after(()=>{if (old === undefined) delete process.env[key]; else process.env[key]=old})
  }
  process.env.SYSTEM_ONE_API_KEY='private-test-key'
  process.env.DECISIONS_API_KEY='private-decisions-key'
  t.mock.method(globalThis,'fetch',async ()=>{throw Error('unexpected request')})
})

test('automatic advice sends only risk indicators, caches the result and never authorizes a candidate',async t=>{
  const {root,out,file} = repo(t)
  const original = git(root,'rev-parse','HEAD')
  const payloads = []
  fetch.mock.mockImplementation(async (_url,options)=>{
    payloads.push(JSON.parse(options.body))
    return success(0)
  })
  const [item] = await run(root,config,worker)
  assert.equal(item.state,'needs-human',item.error)
  assert.equal(git(root,'rev-parse','HEAD'),original)
  assert.equal(payloads.length,1)
  assert.deepEqual(payloads[0].state,{
    lines:1,files:1,binary:false,highRiskPath:true,largeChange:true,explicitHuman:true,
    checksPassed:true,manualMode:false
  })
  assert.doesNotMatch(JSON.stringify(payloads),/private-|[0-9a-f]{40}/i)
  const receipt = JSON.parse(readFileSync(file))
  assert.equal(receipt.status,'ok')
  assert.equal(receipt.probability,0)
  assert.equal(receipt.provider,'systemOne')
  assert.equal(receipt.requestedModel,'jev')
  assert.equal(receipt.model,'jev-v1')
  assert.equal(receipt.head,item.head)
  assert.equal(receipt.snapshot,item.merge.snapshot)
  assert.equal(statSync(file).mode & 0o077,0)
  assert.equal(existsSync(join(out,'human.json')),false)
  assert.deepEqual(await advise(root,config,ticket.id),receipt)
  assert.deepEqual(status(root),[item])
  assert.equal(fetch.mock.callCount(),1)
  // Removing advisory evidence cannot stop a real human decision.
  rmSync(file)
  const queued = decide(root,item.id,'approve',{config,attempt:1,head:item.head,reason:'fixture verified'})
  assert.equal(queued.state,'merge-queued')
  await assert.rejects(advise(root,config,ticket.id),/needs-human/)
})

test('opt-in manual advice is worker-proof, redacts failures, allows retries and rejects stale evidence',async t=>{
  const {root,out,file} = repo(t)
  const policy = {...config,approval:{provider:'systemOne',model:'jev'}}
  const [item] = await run(root,policy,worker)
  assert.equal(item.state,'needs-human')
  assert.equal(existsSync(file),false)
  for (const key of ['FACTORY_WORKER','FACTORY_ROLE']) {
    process.env[key]='1'
    await assert.rejects(advise(root,policy,ticket.id),/workers/)
    delete process.env[key]
  }
  await assert.rejects(advise(root,{...policy,merge:{mode:'auto'}},ticket.id),/policy/)
  assert.equal(fetch.mock.callCount(),0)
  fetch.mock.mockImplementation(async ()=>{throw Error('private-test-key private-error')})
  const failed = await advise(root,policy,ticket.id)
  assert.equal(failed.status,'unavailable')
  assert.doesNotMatch(readFileSync(file,'utf8'),/private-test-key|private-error/)
  fetch.mock.mockImplementation(async ()=>success(1))
  assert.equal((await advise(root,policy,ticket.id)).probability,1)
  assert.deepEqual(status(root),[item])
  writeFileSync(join(out,'0-review.json'),'tampered')
  await assert.rejects(advise(root,policy,ticket.id),/evidence/)
  assert.equal(fetch.mock.callCount(),2)
})

test('auto opt-out in watch mode suppresses disclosure, and advice cannot race a human rejection',async t=>{
  const {root,file} = repo(t)
  const live = {...config,approval:{...config.approval,auto:false}}
  const [item] = await run(root,config,worker,{readConfig:()=>live})
  assert.equal(fetch.mock.callCount(),0)
  fetch.mock.mockImplementation(async ()=>{
    decide(root,item.id,'reject',{head:item.head,attempt:1,reason:'operator decision'})
    return success(0.2)
  })
  await assert.rejects(advise(root,live,item.id),/Ticket changed/)
  assert.equal(status(root)[0].state,'rejected')
  assert.equal(existsSync(file),false)
})

test('missing credential leaves human review available and CLI emits a redacted JSON receipt',async t=>{
  const {root,file} = repo(t)
  delete process.env.SYSTEM_ONE_API_KEY
  const [item] = await run(root,config,worker)
  assert.equal(item.state,'needs-human')
  assert.equal(fetch.mock.callCount(),0)
  assert.equal(JSON.parse(readFileSync(file)).status,'unavailable')
  writeFileSync(join(root,'.factory/config.json'),JSON.stringify(config))
  const proc = spawnSync(process.execPath,[...offline,cli,'advise',item.id],{cwd:root,encoding:'utf8'})
  assert.equal(proc.status,1,proc.stderr)
  assert.equal(JSON.parse(proc.stdout).status,'unavailable')
  assert.match(proc.stderr,/SYSTEM_ONE_API_KEY/)
  assert.deepEqual(status(root),[item])
})

test('CLI credentials stay out of worker commands and checks even when explicitly requested in checkEnv',t=>{
  const {root} = repo(t)
  const cfg = {...config,approval:undefined,runner:'command',command:[process.execPath,'--input-type=module','-e',`
    import fs from 'node:fs'
    import { commandSpecReply } from ${JSON.stringify(new URL('./worker-fixture.mjs', import.meta.url))}
    ${noKeys}
    const reply = commandSpecReply(fs.readFileSync(0,'utf8'))
    if (process.env.FACTORY_ROLE === 'build') fs.writeFileSync('file','x')
    console.log(reply?.text ?? 'done')
  `]}
  writeFileSync(join(root,'.factory/config.json'),JSON.stringify(cfg))
  const proc = spawnSync(process.execPath,[...offline,cli,'run'],{cwd:root,encoding:'utf8'})
  assert.equal(proc.status,1,proc.stderr)
  assert.equal(JSON.parse(proc.stdout)[0].state,'needs-human',proc.stderr)
  assert.doesNotMatch(proc.stdout+proc.stderr,/private-test-key|private-decisions-key/)
})

for (const mode of ['manual','auto']) test(mode + ' still reports measured risk without changing admission',async t=>{
  const {root} = repo(t)
  let state
  fetch.mock.mockImplementation(async (_url,options)=>{
    state = JSON.parse(options.body).state
    return success(0.7)
  })
  const [item] = await run(root,{...config,merge:{...config.merge,mode}},worker)
  assert.equal(item.state,'needs-human')
  assert.deepEqual(item.merge.reasons,mode === 'manual' ? ['explicit-human','manual-mode'] : ['explicit-human'])
  assert.equal(state.highRiskPath,true)
  assert.equal(state.largeChange,true)
  assert.equal(state.manualMode,mode === 'manual')
})

for (const change of [{provider:'decisionsApi'},{model:'jev-2'}]) {
  test('watch suppresses automatic advice when the selected '+Object.keys(change)[0]+' changes',async t=>{
    const {root,file} = repo(t)
    const live = {...config,approval:{...config.approval,...change}}
    const [item] = await run(root,config,worker,{readConfig:()=>live})
    assert.equal(item.state,'needs-human',item.error)
    assert.equal(fetch.mock.callCount(),0)
    assert.equal(existsSync(file),false)
  })
}

test('automatic and manual advice reuse only the same provider and requested model across switches',async t=>{
  const {root,out,file} = repo(t)
  const requests = []
  fetch.mock.mockImplementation(async (url,options)=>{
    const {model} = JSON.parse(options.body)
    requests.push([url,model])
    return url === 'https://system-one.dev/v1/systemone' ? success(0.9) : Response.json(response)
  })
  const [item] = await run(root,{...decisions,approval:{...decisions.approval,auto:true}},worker)
  assert.equal(item.state,'needs-human',item.error)
  assert.equal(requests.length,1)
  const first = await advise(root,decisions,item.id)
  assert.equal(first.model,response.data.result.model)
  assert.equal(first.requestedModel,decisions.approval.model)
  assert.equal(first.provider,'decisionsApi')
  assert.equal(first.probability,0.43)
  assert.equal(requests.length,1)
  const other = {...config,approval:{provider:'systemOne',model:decisions.approval.model}}
  const second = await advise(root,other,item.id)
  assert.equal(second.probability,0.9)
  const next = {...config,approval:{provider:'decisionsApi',model:'jev'}}
  assert.equal((await advise(root,next,item.id)).requestedModel,'jev')
  assert.deepEqual(await advise(root,other,item.id),second)
  assert.deepEqual(await advise(root,decisions,item.id),first)
  assert.deepEqual(JSON.parse(readFileSync(file)),first)
  assert.deepEqual(requests,[
    ['https://decisions-api.dev/v1/systemone',decisions.approval.model],
    ['https://system-one.dev/v1/systemone',decisions.approval.model],
    ['https://decisions-api.dev/v1/systemone','jev']
  ])
  assert.equal(existsSync(join(out,'system-one.json')),false)
  assert.equal(existsSync(join(out,'human.json')),false)
  assert.deepEqual(status(root),[item])
})

test('legacy system-one.json can only supply a matching System One result',async t=>{
  const {root,out,file} = repo(t)
  const [item] = await run(root,decisions,worker)
  const legacy = join(out,'system-one.json')
  const receipt = {id:item.id,attempt:item.attempt,head:item.head,snapshot:item.merge.snapshot,
    provider:'systemOne',requestedModel:'jev',model:'jev-v1',status:'ok',at:new Date().toISOString(),probability:0.08}
  writeFileSync(legacy,JSON.stringify(receipt))
  assert.deepEqual(await advise(root,config,item.id),receipt)
  assert.deepEqual(JSON.parse(readFileSync(file)),receipt)
  assert.equal(fetch.mock.callCount(),0)
  writeFileSync(legacy,JSON.stringify({...receipt,provider:'decisionsApi',requestedModel:decisions.approval.model}))
  fetch.mock.mockImplementation(async ()=>Response.json(response))
  assert.equal((await advise(root,decisions,item.id)).probability,0.43)
  assert.equal(fetch.mock.callCount(),1)
})

test('CLI selects the Decisions API credential and prints the response model separately from the request',async t=>{
  const {root,file} = repo(t)
  const [item] = await run(root,decisions,worker)
  writeFileSync(join(root,'.factory/config.json'),JSON.stringify(decisions))
  const preload = `globalThis.fetch = async (url,options) => {
    if (process.env.SYSTEM_ONE_API_KEY || process.env.DECISIONS_API_KEY ||
        url !== 'https://decisions-api.dev/v1/systemone' ||
        options.headers.authorization !== 'Bearer private-decisions-key') process.exit(10)
    return Response.json(${JSON.stringify(response)})
  }`
  const args = ['--import','data:text/javascript,'+encodeURIComponent(preload),cli,'advise',item.id]
  const missing = spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',
    env:{...process.env,DECISIONS_API_KEY:undefined}})
  assert.equal(missing.status,1,missing.stderr)
  assert.match(missing.stderr,/DECISIONS_API_KEY/)
  assert.doesNotMatch(missing.stderr,/SYSTEM_ONE_API_KEY/)
  const proc = spawnSync(process.execPath,args,{cwd:root,encoding:'utf8'})
  assert.equal(proc.status,0,proc.stderr)
  const result = JSON.parse(proc.stdout)
  assert.deepEqual(result,JSON.parse(readFileSync(file)))
  assert.equal(result.model,response.data.result.model)
  assert.equal(result.requestedModel,decisions.approval.model)
  assert.doesNotMatch(proc.stdout+proc.stderr,/private-test-key|private-decisions-key/)
  assert.deepEqual(status(root),[item])
})

test('direct invocations also strip all registered credentials',async t=>{
  const {root} = repo(t)
  const invoke = createInvoker(root,{runner:'command',command:[process.execPath,'-e',noKeys+'console.log("done")']},
    {name:'test',roles:{build:'fixture'}})
  assert.deepEqual(await invoke({role:'build',cwd:root,ticket}),{text:'done'})
})

test('direct engine and workspace Git hooks cannot inherit advisory credentials',async t=>{
  const {root} = repo(t)
  const hooks = mkdtempSync(join(root,'.git/approval-hooks-'))
  git(root,'config','core.hooksPath',hooks)
  for (const hook of ['post-checkout','pre-commit']) {
    writeFileSync(join(hooks,hook),'#!/bin/sh\n[ -z "$SYSTEM_ONE_API_KEY$DECISIONS_API_KEY" ] || exit 1\n: > "$0.executed"\n',
      {mode:0o700})
  }
  const [item] = await run(root,decisions,worker)
  assert.equal(item.state,'needs-human',item.error)
  assert.equal(existsSync(join(hooks,'post-checkout.executed')),true)
  assert.equal(existsSync(join(hooks,'pre-commit.executed')),true)
})
