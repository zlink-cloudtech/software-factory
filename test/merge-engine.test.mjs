import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enqueue, run, status, retry, decide } from '../src/engine.mjs'

const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const file = (dir,name) => readFileSync(join(dir,name),'utf8')
function repo(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'factory-engine-')))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  git(root,'init','-b','main')
  git(root,'config','user.name','Factory test')
  git(root,'config','user.email','test@example.invalid')
  git(root,'config','commit.gpgsign','false')
  git(root,'config','core.hooksPath','/dev/null')
  writeFileSync(join(root,'.gitignore'),'.factory/state/\n')
  writeFileSync(join(root,'existing'),'unchanged')
  git(root,'add','.')
  git(root,'commit','-m','seed')
  return root
}
const config = {baseBranch:'main', concurrency:2, maxRepairs:1, check:[process.execPath,'-e','console.log("tests ran")']}
const ticket = (id,...dependsOn) => ({id,title:'Work on ' + id,body:'ticket',dependsOn})
const manual = {...config,merge:{mode:'manual'}}
const owner = (item,extra={})=>({head:item.head,attempt:item.attempt,config:manual,reason:'verified tests',...extra})
const refuse = () => assert.fail('Resuming a merge must not call an agent')
function worker({ticket:{id},cwd,role}) {
  if (role === 'build') writeFileSync(join(cwd,id),'ok')
  assert.notEqual(role,'approve')
  return {text:'MERGE',verdict:'MERGE'}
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
  const root = repo(t)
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
  const [held] = await run(root,{...auto,protectedPaths:['one']},worker)
  assert.equal(held.state,'held')
  assert.throws(()=>decide(root,'one','approve',owner(held)))
  retry(root,'one')
  const [pending] = await run(root,auto,worker)
  assert.equal(pending.state,'needs-human')
  assert.equal(pending.needsHuman,true)
  const rejected = decide(root,'one','reject',owner(pending,{reason:'out of scope'}))
  assert.equal(rejected.merge.decision.action,'reject')
  assert.equal(rejected.merge.decision.reason,'out of scope')
  assert.throws(()=>retry(root,'one'))
  assert.throws(()=>decide(root,'one','approve',owner(pending)))
  assert.deepEqual((await run(root,auto,refuse)).map(x=>x.state),['rejected','queued'])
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
  const [first,second] = await run(root,manual,worker)
  decide(root,'z','approve',owner(second))
  decide(root,'a','approve',owner(first))
  const [a,z] = await run(root,manual,refuse)
  assert.equal(a.state,'merged',a.error)
  assert.equal(z.state,'merged',z.error)
  assert.equal(git(root,'rev-parse',a.target+'^1'),z.target)
})

test('approved queue cannot bypass policy drift, head drift or a missing human receipt',async t=>{
  const root=repo(t)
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

test('candidate checks cannot be changed during review', async t=>{
  const root=repo(t)
  enqueue(root,ticket('changed'))
  const [item]=await run(root,config,input=>{
    if (input.role==='review') writeFileSync(join(root,'.factory/state/runs/changed/1/0-check.json'),'{"ok":false}')
    return worker(input)
  })
  assert.equal(item.state,'held')
  assert.equal(git(root,'rev-parse','HEAD'),item.base)
})

test('removing the operator receipt during integration prevents fast-forward', async t=>{
  const root=repo(t)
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
    if (input.role==='review') live=manual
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
