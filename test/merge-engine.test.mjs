import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workspaceProvider } from '../src/adapters/workspace.mjs'
import { enqueue, run, status, retry, decide, deliver, deliveryPolicy } from '../src/engine.mjs'
import { specReply } from './worker-fixture.mjs'

const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const file = (dir,name) => readFileSync(join(dir,name),'utf8')
function repo(t,{legacy=false}={}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'factory-engine-')))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  git(root,'init','-b','main')
  git(root,'config','user.name','Factory test')
  git(root,'config','user.email','test@example.invalid')
  git(root,'config','commit.gpgsign','false')
  git(root,'config','core.hooksPath','/dev/null')
  if (legacy) mkdirSync(join(root,'.factory/state'),{recursive:true})
  writeFileSync(join(root,'.gitignore'),'.factory/state/\n')
  writeFileSync(join(root,'existing'),'unchanged')
  git(root,'add','.')
  git(root,'commit','-m','seed')
  return root
}
const config = {issues:{provider:'none'},baseBranch:'main', concurrency:2, maxRepairs:1, check:[process.execPath,'-e','console.log("tests ran")']}
const ticket = (id,...dependsOn) => ({id,title:'Work on ' + id,body:'ticket',dependsOn})
const manual = {...config,merge:{mode:'manual'}}
const owner = (item,extra={})=>({head:item.head,attempt:item.attempt,config:manual,reason:'verified tests',...extra})
const refuse = () => assert.fail('Resuming a merge must not call an agent')
function worker(task) {
  const {ticket:{id},cwd,role} = task
  if (role === 'build') writeFileSync(join(cwd,id),'ok')
  assert.notEqual(role,'approve')
  return specReply(task) ?? {text:'MERGE',verdict:'MERGE'}
}
// Status order follows createdAt then id; when creation times tie, child sorts
// before one. Assert on the specific tickets, including exact membership.
function byId(items, ...ids) {
  assert.deepEqual([...items].map(x => x.id).sort(), [...ids].sort())
  const map = new Map(items.map(x => [x.id, x]))
  return ids.map(id => map.get(id))
}

// Simulate local operator and worker contexts only inside the disposable test process.
test.beforeEach(t=>{
  for (const key of ['FACTORY_WORKER','FACTORY_ROLE']) {
    const old = process.env[key]
    delete process.env[key]
    t.after(()=>{if (old === undefined) delete process.env[key]; else process.env[key]=old})
  }
})

test('manual decision is one-shot, bound to the full candidate and audited across restart',async t=>{
  const root = repo(t,{legacy:true})
  const initial = git(root,'rev-parse','HEAD')
  enqueue(root,ticket('one'))
  const [item] = await run(root,manual,worker)
  assert.equal(item.state,'needs-human')
  assert.equal(git(root,'rev-parse','HEAD'),initial)
  assert.throws(()=>retry(root,item.id))
  const [unchanged] = await run(root,{...config,merge:{mode:'auto'}},refuse)
  assert.equal(unchanged.state,'needs-human')
  for (const bad of [{attempt:undefined},{config:undefined},{head:'0'.repeat(40)},{head:item.head.slice(0,7)},{reason:' '},{attempt:2},{config}])
    assert.throws(()=>decide(root,'one','approve',owner(item,bad)))
  for (const key of ['FACTORY_WORKER','FACTORY_ROLE']) {
    process.env[key] = ''
    assert.throws(()=>decide(root,'one','approve',owner(item)),/workers/)
    delete process.env[key]
  }
  const queued = decide(root,'one','approve',owner(item,{config:manual}))
  assert.equal(queued.state,'merge-queued')
  assert.throws(()=>decide(root,'one','reject',owner(item)))
  const out = join(root,'.factory/state/runs/one/1')
  assert.deepEqual(JSON.parse(file(out,'human.json')),queued.merge.decision)
  const [merged] = await run(root,manual,refuse)
  assert.equal(merged.state,'merged',merged.error)
  assert.equal(merged.head,item.head)
  assert.equal(merged.attempt,1)
  assert.equal(git(root,'rev-parse','HEAD^2'),item.head)
  assert.equal(JSON.parse(file(out,'0-integration-check.json')).head,merged.target)
  await run(root,manual,refuse)
  assert.equal(git(root,'rev-parse','HEAD'),merged.target)
})

test('explicit human review survives retry, rejection never unlocks dependents',async t=>{
  const root=repo(t)
  assert.throws(()=>enqueue(root,{...ticket('bad'),needsHuman:'yes'}))
  enqueue(root,{...ticket('one'),needsHuman:true})
  enqueue(root,ticket('child','one'))
  const auto={...config,merge:{mode:'auto'}}
  const [held] = byId(await run(root,{...auto,protectedPaths:['one']},worker),'one','child')
  assert.equal(held.state,'held')
  assert.throws(()=>decide(root,'one','approve',owner(held)))
  retry(root,'one')
  const [pending] = byId(await run(root,auto,worker),'one','child')
  assert.equal(pending.state,'needs-human')
  assert.equal(pending.needsHuman,true)
  const rejected = decide(root,'one','reject',owner(pending,{reason:'out of scope'}))
  assert.equal(rejected.merge.decision.action,'reject')
  assert.equal(rejected.merge.decision.reason,'out of scope')
  assert.throws(()=>retry(root,'one'))
  assert.throws(()=>decide(root,'one','approve',owner(pending)))
  const [stateOne, stateChild] = byId(await run(root,auto,refuse), 'one', 'child')
  assert.equal(stateOne.state,'rejected')
  assert.equal(stateChild.state,'queued')
})

test('real diff line counts include deletions and unknown binary sizes require review',async t=>{
  const root=repo(t)
  for (const id of ['binary','existing','private','safe']) enqueue(root,ticket(id))
  const cfg={...config,merge:{maxDiffLines:1,humanPaths:['private']}}
  const items = await run(root,cfg,task=>{
    if (task.role==='build' && task.ticket.id==='binary') {
      writeFileSync(join(task.cwd,'binary'),Buffer.from([0,1,2,0]))
      return {text:'built'}
    }
    return worker(task)
  })
  const rows=Object.fromEntries(items.map(x=>[x.id,x]))
  assert.equal(rows.binary.merge.lines,null)
  assert.equal(rows.existing.merge.lines,2)
  for (const id of ['binary','existing','private']) assert.equal(rows[id].state,'needs-human')
  assert.equal(rows.safe.state,'merged')
})

test('approved queue resumes in approval order and retests against the latest branch',async t=>{
  const root=repo(t)
  for (const id of ['a','z']) enqueue(root,ticket(id))
  const [first,second] = byId(await run(root,manual,worker),'a','z')
  for (const item of [first,second]) assert.equal(item.state,'needs-human',item.error)
  decide(root,'z','approve',owner(second))
  decide(root,'a','approve',owner(first))
  const [a,z] = byId(await run(root,manual,refuse),'a','z')
  assert.equal(a.state,'merged',a.error)
  assert.equal(z.state,'merged',z.error)
  assert.equal(git(root,'rev-parse',a.target+'^1'),z.target)
})

test('approved queue cannot bypass policy drift, head drift or a missing human receipt',async t=>{
  const root=repo(t,{legacy:true})
  for (const id of ['config','moved','missing','forged']) enqueue(root,ticket(id))
  for (const item of await run(root,manual,worker)) decide(root,item.id,'approve',owner(item))
  const rows=status(root)
  const moved=rows.find(x=>x.id==='moved')
  git(root,'update-ref','refs/heads/'+moved.branch,moved.base)
  rmSync(join(root,'.factory/state/runs/missing/1/human.json'))
  const forged=rows.find(x=>x.id==='forged')
  forged.merge.decision.head=forged.base
  writeFileSync(join(root,'.factory/state/queue/forged.json'),JSON.stringify(forged))
  const first=rows.find(x=>x.id==='config')
  // Delay the configuration row until the other integrity checks have run.
  const fileName=join(root,'.factory/state/queue/config.json')
  writeFileSync(fileName,JSON.stringify({...first,state:'needs-human'}))
  const checked=await run(root,manual,refuse)
  for (const row of checked.filter(x=>x.id!=='config')) assert.ok(['held','failed'].includes(row.state))
  writeFileSync(fileName,JSON.stringify(first))
  assert.equal((await run(root,config,refuse)).find(x=>x.id==='config').state,'held')
  assert.equal(git(root,'rev-parse','HEAD'),first.base)
})

test('approval requires an unchanged candidate, rejection can retire a stale one', async t=>{
  const root=repo(t)
  enqueue(root,ticket('moved'))
  const [item] = await run(root,manual,worker)
  git(root,'update-ref','refs/heads/'+item.branch,item.base)
  assert.throws(()=>decide(root,item.id,'approve',owner(item)))
  assert.equal(decide(root,item.id,'reject',owner(item)).state,'rejected')
})

test('legacy merge queue without bound plan evidence cannot enter integration',async t=>{
  const root=repo(t,{legacy:true})
  enqueue(root,ticket('legacy'))
  const [candidate]=await run(root,manual,worker)
  const queued=decide(root,candidate.id,'approve',owner(candidate))
  const path=join(root,'.factory/state/runs/legacy/1/policy.json')
  const policy=JSON.parse(readFileSync(path,'utf8'))
  delete policy.basis
  delete policy.evidenceVersion
  const bytes=JSON.stringify(policy)
  writeFileSync(path,bytes)
  queued.merge.snapshot=createHash('sha256').update(bytes).digest('hex')
  delete queued.planning
  writeFileSync(join(root,'.factory/state/queue/legacy.json'),JSON.stringify(queued))
  const [held]=await run(root,manual,refuse)
  assert.equal(held.state,'held')
  assert.match(held.error,/candidate acceptance evidence/)
  assert.equal(git(root,'rev-parse','main'),candidate.base)
  assert.equal(retry(root,candidate.id).state,'queued')
})

test('a failed scoped acceptance command blocks a green local candidate',async t=>{
  const root=repo(t)
  enqueue(root,ticket('one'))
  const [candidate]=await run(root,manual,worker)
  decide(root,candidate.id,'reject',owner(candidate))
  const subject='two'
  enqueue(root,ticket(subject))
  const checked=await run(root,{...config,maxRepairs:0,acceptanceChecks:{
    [subject]:{revision:candidate.planning.gate.digest,criteria:{AC1:[process.execPath,'-e','process.exit(1)']}}
  }},worker)
  const held=checked.find(item=>item.id===subject)
  assert.equal(held.state,'held')
  assert.match(held.error,/budget exhausted/)
  assert.equal(git(root,'rev-parse','main'),candidate.base)
})

test('candidate checks cannot be changed during review', async t=>{
  const root=repo(t,{legacy:true})
  enqueue(root,ticket('changed'))
  const [item]=await run(root,config,input=>{
    if ((input.phase ?? input.role) === 'review') writeFileSync(join(root,'.factory/state/runs/changed/1/0-check.json'),'{"ok":false}')
    return worker(input)
  })
  assert.equal(item.state,'held')
  assert.equal(git(root,'rev-parse','HEAD'),item.base)
})

test('removing the operator receipt during integration prevents fast-forward', async t=>{
  const root=repo(t,{legacy:true})
  enqueue(root,ticket('lost'))
  const receipt = join(root,'.factory/state/runs/lost/1/human.json')
  const cfg = {...manual,check:[process.execPath,'-e',
    'require("fs").rmSync('+JSON.stringify(receipt)+',{force:true})']}
  const [candidate] = await run(root,cfg,worker)
  decide(root,candidate.id,'approve',owner(candidate,{config:cfg}))
  const [item] = await run(root,cfg,refuse)
  assert.ok(['held','failed'].includes(item.state))
  assert.equal(git(root,'rev-parse','HEAD'),item.base)
})

test('a live coordinator stops when its loaded policy becomes stale',async t=>{
  const root=repo(t)
  enqueue(root,ticket('stale'))
  let live=config
  const [item]=await run(root,config,input=>{
    if ((input.phase ?? input.role) === 'review') live=manual
    return worker(input)
  },{readConfig:()=>live})
  assert.equal(item.state,'held')
  assert.equal(git(root,'rev-parse','HEAD'),item.base)
})

test('watch admits an exact operator approval without occupying the only worker slot',async t=>{
  const root=repo(t)
  enqueue(root,ticket('live'))
  const ctrl=new AbortController()
  const monitor=setInterval(()=>{
    const [item]=status(root)
    if (item.state==='needs-human') decide(root,item.id,'approve',owner(item))
    if (item.state==='merged') ctrl.abort()
  },20)
  const timeout=setTimeout(()=>ctrl.abort(),20000)
  t.after(()=>{clearInterval(monitor);clearTimeout(timeout)})
  const [item]=await run(root,{...manual,concurrency:1,pollMs:15},worker,{signal:ctrl.signal,watch:true})
  assert.equal(item.state,'merged',JSON.stringify(item))
  assert.equal(git(root,'worktree','list','--porcelain').split('worktree ').length,2)
})

test('case or Unicode composition cannot evade protected paths',async t=>{
  const root=repo(t)
  for (const id of ['upper','unicode']) enqueue(root,ticket(id))
  const cfg={...config,protectedPaths:['.github','café']}
  const items=await run(root,cfg,task=>{
    if (task.role==='build') writeFileSync(join(task.cwd,task.ticket.id==='upper'?'.GitHub':'cafe\u0301'),'blocked')
    return worker(task)
  })
  assert.ok(items.every(x=>x.state==='held' && /Protected path/.test(x.error)),JSON.stringify(items))
})

const pr = {...config, delivery:{mode:'pull-request'}}
const receipt = {number:42,url:'https://github.com/example/repo/pull/42'}

test('PR delivery mode is explicit, strictly parsed and part of approval evidence',async t=>{
  assert.deepEqual(deliveryPolicy(),{mode:'local'})
  for (const delivery of [{},null,undefined,'pull-request',[],{mode:'local',skip:true},{mode:'pr'}])
    assert.throws(()=>deliveryPolicy({delivery}),/delivery/)
  const root = repo(t,{legacy:true})
  enqueue(root,{...ticket('one'),needsHuman:true})
  const [waiting] = await run(root,pr,worker)
  assert.throws(()=>decide(root,'one','approve',owner(waiting,{config})),/policy/)
  decide(root,'one','approve',owner(waiting,{config:pr}))
  const [ready] = await run(root,pr,refuse)
  assert.equal(ready.state,'pr-ready',ready.error)
  rmSync(join(root,'.factory/state/runs/one/1/human.json'))
  assert.throws(()=>deliver(root,pr,'one','open',refuse),/human.json/)
})

test('PR integration pins both commits, releases native leases, waits for verified local merge',async t=>{
  const root=repo(t)
  const base=git(root,'rev-parse','HEAD')
  enqueue(root,ticket('one'))
  enqueue(root,ticket('child','one'))
  const [ready,blocked]=byId(await run(root,pr,worker),'one','child')
  assert.equal(ready.state,'pr-ready',ready.error)
  assert.equal(blocked.state,'queued')
  assert.equal(git(root,'rev-parse','HEAD'),base)
  assert.equal(git(root,'rev-parse','refs/factory/pr/one/1/head'),ready.head)
  assert.equal(git(root,'rev-parse','refs/factory/pr/one/1/integration/'+ready.prTested),ready.prTested)
  assert.equal(git(root,'worktree','list','--porcelain').split('worktree ').length,2)
  git(root,'branch','-D',ready.branch)
  assert.throws(()=>deliver(root,config,'one','open',refuse),/delivery/)
  assert.throws(()=>deliver(root,pr,'one','sync',refuse),/state/)
  for (const key of ['FACTORY_WORKER','FACTORY_ROLE']) {
    process.env[key]='1'
    assert.throws(()=>deliver(root,pr,'one','open',refuse),/workers/)
    delete process.env[key]
  }
  for (const r of [{number:43,url:receipt.url},{number:42,url:'https://example.com/pull/42'},null])
    assert.throws(()=>deliver(root,pr,'one','open',()=>r),/receipt/)
  const opened=deliver(root,pr,'one','open',({action,item,cwd,baseBranch})=>{
    assert.equal(action,'open')
    assert.equal(item.head,ready.head)
    assert.equal(item.prBase,base)
    assert.equal(cwd,root)
    assert.equal(baseBranch,'main')
    assert.throws(()=>deliver(root,pr,'one','open',refuse),/coordinator/)
    return receipt
  })
  assert.equal(opened.state,'pr-open')
  assert.deepEqual(opened.pr,receipt)
  assert.throws(()=>deliver(root,pr,'one','open',refuse),/state/)
  for (const r of [{},{mergeCommit:base},{mergeCommit:'HEAD'},{mergeCommit:ready.prTested},{closed:true,mergeCommit:base}])
    assert.throws(()=>deliver(root,pr,'one','sync',()=>r),/receipt|local base/)
  const [syncOne, syncChild] = byId(await run(root,pr,refuse), 'one', 'child')
  assert.equal(syncOne.state,'pr-open')
  assert.equal(syncChild.state,'queued')
  git(root,'merge','--ff-only',ready.prTested)
  const merged=deliver(root,pr,'one','sync',({item})=>{
    assert.deepEqual(item.pr,receipt)
    return {mergeCommit:ready.prTested}
  })
  assert.equal(merged.state,'merged')
  assert.equal(merged.target,ready.prTested)
  const [, mergedChild] = byId(await run(root,pr,worker), 'one', 'child')
  assert.equal(mergedChild.state,'pr-ready')
})

test('PR opening requeues if the base advanced. Closed PRs never release dependents',async t=>{
  const root=repo(t)
  enqueue(root,ticket('one'))
  enqueue(root,ticket('child','one'))
  const [ready]=byId(await run(root,pr,worker),'one','child')
  git(root,'commit','--allow-empty','-m','updated')
  const latest=git(root,'rev-parse','HEAD')
  assert.equal(deliver(root,pr,'one','open',refuse).state,'merge-queued')
  const [again]=byId(await run(root,pr,refuse),'one','child')
  assert.equal(again.state,'pr-ready',again.error)
  assert.equal(again.prBase,latest)
  assert.equal(again.head,ready.head)
  assert.notEqual(again.prTested,ready.prTested)
  deliver(root,pr,'one','open',()=>receipt)
  assert.equal(deliver(root,pr,'one','sync',()=>({closed:true})).state,'rejected')
  const [closedOne, closedChild] = byId(await run(root,pr,refuse), 'one', 'child')
  assert.equal(closedOne.state,'rejected')
  assert.equal(closedChild.state,'queued')
  assert.equal(git(root,'rev-parse','HEAD'),latest)
})

test('PR open rejects changed pinned head, policy, and integration evidence',async t=>{
  const root=repo(t,{legacy:true})
  enqueue(root,ticket('one'))
  const [ready]=await run(root,pr,worker)
  const pin='refs/factory/pr/one/1/head'
  git(root,'update-ref',pin,ready.base)
  assert.throws(()=>deliver(root,pr,'one','open',refuse),/Candidate/)
  git(root,'update-ref',pin,ready.head)
  assert.throws(()=>deliver(root,{...pr,merge:{mode:'manual'}},'one','open',refuse),/policy/)
  writeFileSync(join(root,'.factory/state/runs/one/1/0-integration-check.json'),'{}')
  assert.throws(()=>deliver(root,pr,'one','open',refuse),/Integration evidence/)
  assert.equal(status(root)[0].state,'pr-ready')
})

test('unmerged work requires a matching PR pin for the same ticket before release',async t=>{
  const root=repo(t)
  const provider=workspaceProvider(root)
  const base=git(root,'rev-parse','HEAD')
  const first=await provider.acquire({id:'one',purpose:'work',attempt:1,ref:base,out:root})
  git(first.cwd,'commit','--allow-empty','-m','candidate')
  const sha=git(first.cwd,'rev-parse','HEAD')
  const foreign='refs/factory/pr/two/1/head'
  git(root,'update-ref',foreign,sha)
  await assert.rejects(provider.release(first,foreign),/Unverified PR/)
  assert.equal(git(first.cwd,'rev-parse','HEAD'),sha)
  const out=join(root,'another')
  mkdirSync(out)
  const second=await provider.acquire({id:'two',purpose:'work',attempt:1,ref:base,out})
  git(second.cwd,'commit','--allow-empty','-m','another')
  await assert.rejects(provider.release(second,foreign),/Unverified PR/)
  assert.notEqual(git(second.cwd,'rev-parse','HEAD'),sha)
})

test('PR repair checks progress but never publishes the failed tree as history',async t=>{
  const root=repo(t)
  enqueue(root,ticket('one'))
  const policy={...pr,check:[process.execPath,'-e','process.exit(require("fs").readFileSync("one","utf8")==="fixed"?0:1)']}
  let failed
  const [ready]=await run(root,policy,task=>{
    if ((task.phase ?? task.role) === 'repair') {
      failed=task.head
      writeFileSync(join(task.cwd,'one'),'fixed')
    }
    return worker(task)
  })
  assert.equal(ready.state,'pr-ready',ready.error)
  assert.equal(git(root,'show',failed+':one'),'ok')
  assert.equal(git(root,'show',ready.head+':one'),'fixed')
  assert.equal(git(root,'rev-list','--parents','-n','1',ready.head),ready.head+' '+ready.base)
  assert.throws(()=>git(root,'merge-base','--is-ancestor',failed,ready.head))
  assert.equal(deliver(root,policy,'one','open',()=>receipt).state,'pr-open')
})

test('PR restart cannot infer a merge from a stale fast-forward checkpoint',async t=>{
  const root=repo(t,{legacy:true})
  const row=enqueue(root,ticket('one'))
  enqueue(root,ticket('child','one'))
  writeFileSync(join(root,'.factory/state/queue/one.json'),JSON.stringify({...row,state:'running',target:git(root,'rev-parse','HEAD')}))
  const [restartOne, restartChild] = byId(await run(root,pr,refuse), 'one', 'child')
  assert.equal(restartOne.state,'failed')
  assert.equal(restartChild.state,'queued')
})

const automatic = {...pr,delivery:{mode:'pull-request',autoMerge:true}}
async function openCandidate(root,policy = automatic) {
  enqueue(root,ticket('one'))
  enqueue(root,ticket('child','one'))
  const [item] = byId(await run(root,policy,worker),'one','child')
  assert.equal(item.state,'pr-ready',item.error)
  return deliver(root,policy,'one','open',()=>receipt)
}

test('PR auto-merge requires project opt-in before admission and strict boolean options',async t=>{
  for (const delivery of [
    {mode:'local',autoMerge:true},{mode:'pull-request',autoMerge:'yes'},
    {mode:'pull-request',autoMerge:1},{mode:'pull-request',autoMerge:null}
  ]) assert.throws(()=>deliveryPolicy({delivery}),/delivery/)
  const root = repo(t)
  await openCandidate(root,pr)
  let calls = 0
  const autoMerge = ()=>{calls++;return {status:'merged'}}
  assert.equal(deliver(root,pr,'one','auto-merge',autoMerge).autoMerge,undefined)
  assert.throws(()=>deliver(root,automatic,'one','auto-merge',autoMerge),/policy/)
  await run(root,pr,refuse,{autoMerge})
  assert.equal(calls,0)
})

test('auto-merge can retry a pending check, but GitHub success alone never releases dependents',async t=>{
  const root = repo(t)
  const opened = await openCandidate(root)
  for (const invalid of [null,{status:'ok'},{status:'merged',merged:true}])
    assert.throws(()=>deliver(root,automatic,'one','auto-merge',()=>invalid),/Invalid auto-merge/)
  const waiting = deliver(root,automatic,'one','auto-merge',()=>({status:'waiting'}))
  assert.equal(waiting.autoMerge,'waiting')
  const calls = []
  const autoMerge = ({action,cwd,item,baseBranch})=>{
    calls.push([action,cwd,item.head,item.pr,baseBranch])
    item.state='merged'
    return {status:'merged'}
  }
  await run(root,automatic,refuse,{autoMerge,readConfig:()=>pr})
  assert.equal(calls.length,0)
  const [attempted,child] = byId(await run(root,automatic,refuse,{autoMerge}), 'one', 'child')
  assert.equal(attempted.state,'pr-open')
  assert.equal(attempted.autoMerge,'merged')
  assert.equal(child.state,'queued')
  assert.equal(git(root,'rev-parse','HEAD'),opened.prBase)
  await run(root,automatic,refuse,{autoMerge})
  deliver(root,automatic,'one','auto-merge',autoMerge)
  assert.deepEqual(calls,[['auto-merge',root,opened.head,receipt,'main']])
  const sync = ()=>deliver(root,automatic,'one','sync',()=>({mergeCommit:opened.prTested}))
  assert.throws(sync,/local base/)
  git(root,'merge','--ff-only',opened.prTested)
  assert.equal(sync().state,'merged')
  const [, autoChild] = byId(await run(root,automatic,worker), 'one', 'child')
  assert.equal(autoChild.state,'pr-ready')
})

test('human path approval authorizes PR creation only, never automatic remote merging',async t=>{
  const root = repo(t)
  const policy = {...automatic,merge:{mode:'risk-based',humanPaths:['one']}}
  enqueue(root,ticket('one'))
  enqueue(root,ticket('child','one'))
  const [waiting] = byId(await run(root,policy,worker),'one','child')
  assert.equal(waiting.state,'needs-human')
  assert.deepEqual(waiting.merge.reasons,['human-path'])
  decide(root,'one','approve',owner(waiting,{config:policy}))
  const [ready] = byId(await run(root,policy,refuse),'one','child')
  assert.equal(ready.state,'pr-ready')
  deliver(root,policy,'one','open',()=>receipt)
  let calls = 0
  const autoMerge = ()=>{calls++;return {status:'merged'}}
  deliver(root,policy,'one','auto-merge',autoMerge)
  await run(root,policy,refuse,{autoMerge})
  assert.equal(deliver(root,policy,'one','sync',()=>({closed:true})).state,'rejected')
  assert.throws(()=>deliver(root,policy,'one','auto-merge',autoMerge),/state/)
  const [humanOne, humanChild] = byId(await run(root,policy,refuse,{autoMerge}), 'one', 'child')
  assert.equal(humanOne.state,'rejected')
  assert.equal(humanChild.state,'queued')
  assert.equal(calls,0)
})

test('auto-merge skips stale bases and rejects tampered evidence without calling the driver',async t=>{
  const root = repo(t,{legacy:true})
  await openCandidate(root)
  let calls = 0
  const autoMerge = ()=>{calls++;return {status:'merged'}}
  const attempt = ()=>deliver(root,automatic,'one','auto-merge',autoMerge)
  git(root,'commit','--allow-empty','-m','updated')
  assert.equal(attempt().autoMerge,undefined)
  writeFileSync(join(root,'.factory/state/runs/one/1/0-integration-check.json'),'{}')
  assert.throws(attempt,/Integration evidence/)
  writeFileSync(join(root,'.factory/state/runs/one/1/policy.json'),'{}')
  assert.throws(attempt,/Policy evidence/)
  const [staleOne, staleChild] = byId(await run(root,automatic,refuse,{autoMerge}), 'one', 'child')
  assert.equal(staleOne.state,'pr-open')
  assert.equal(staleChild.state,'queued')
  assert.equal(calls,0)
})
