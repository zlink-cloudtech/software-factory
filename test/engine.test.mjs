import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync,existsSync,symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enqueue, run, status, retry } from '../src/engine.mjs'
import { exampleSpec } from './spec-examples.mjs'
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
async function good(input) {
  const {role,cwd,ticket:{id}} = input
  if (role === 'build') writeFileSync(join(cwd,id),'done')
  return specReply(input) ?? {text:role + ' evidence'}
}

test('DAG validates inputs and publishes jobs exactly once',t => {
  const root = repo(t)
  for (const id of ['../escape','x..y','job.','bad.lock','x'.repeat(81)]) {
    assert.throws(() => enqueue(root,ticket(id)))
  }
  enqueue(root,ticket('GW.1'))
  assert.throws(() => enqueue(root,ticket('self','self')))
  assert.throws(() => enqueue(root,ticket('child','missing')))
  enqueue(root,ticket('parent'))
  assert.throws(() => enqueue(root,ticket('parent')))
  assert.throws(() => retry(root,'parent'))
  enqueue(root,ticket('child','parent'))
  assert.deepEqual(status(root).find(t=>t.id==='child').dependsOn,['parent'])
})

test('independent worktrees overlap, serial integration checks and dependent work see both results',async t => {
  const root = repo(t,{legacy:true})
  for (const job of [ticket('one'),ticket('two'),ticket('child','one','two')]) enqueue(root,job)
  const started = new Set()
  const both = Promise.withResolvers()
  const timer = setTimeout(()=>both.reject(Error('builds did not overlap')),15000)
  t.after(()=>clearTimeout(timer))
  const result = await run(root,config, async input => {
    const {role,ticket:{id},cwd,spec,feedback,checks,diff} = input
    if (role === 'build' && id !== 'child') {
      started.add(cwd)
      if (started.size === 2) both.resolve()
      await both.promise
      assert.deepEqual(JSON.parse(spec),exampleSpec())
    }
    if (role === 'spec' && id === 'child') {
      assert.equal(file(cwd,'one'),'done')
      assert.equal(file(cwd,'two'),'done')
    }
    if ((input.phase ?? role) === 'review') {
      assert.ok(!started.has(cwd))
      assert.equal(JSON.parse(checks).ok,true)
      assert.match(diff,new RegExp(id))
    }
    assert.notEqual(role,'approve')
    return good(input)
  })
  assert.deepEqual(result.map(t=>t.state),['merged','merged','merged'], JSON.stringify(result))
  assert.equal(started.size,2)
  assert.equal(file(root,'child'),'done')
  assert.equal(git(root,'status','--porcelain'),'')
  assert.equal(git(root,'worktree','list','--porcelain').split('worktree ').length,2)
  for (const {id,target} of result) {
    const out = join(root,'.factory/state/runs',id,'1')
    assert.equal(JSON.parse(file(out,'0-integration-check.json')).head,target)
    assert.equal(JSON.parse(file(out,'0-review.json')).text,'review evidence')
    assert.equal(existsSync(join(out,'0-approve.json')),false)
    assert.match(file(out,'events.jsonl'),/"stage":"merged"/)
  }
})

test('review is advisory even if a mock worker emits a verdict',async t => {
  const root = repo(t,{legacy:true})
  enqueue(root,ticket('advice'))
  const roles = []
  const [item] = await run(root,config,async input => {
    roles.push(input.role)
    if ((input.phase ?? input.role) === 'review') {
      assert.equal(input.feedback,'')
      assert.deepEqual(JSON.parse(input.spec),exampleSpec())
      assert.equal(JSON.parse(input.checks).head,input.head)
      assert.equal(file(input.cwd,'advice'),'done')
      return {text:'Consider another approach. FAIL',verdict:'FAIL'}
    }
    return good(input)
  })
  assert.equal(item.state,'merged',item.error)
  assert.deepEqual(roles,['spec','spec','tech','review','build','review'])
  const report = JSON.parse(file(root,'.factory/state/runs/advice/1/0-review.json'))
  assert.equal(report.text,'Consider another approach. FAIL')
  assert.equal(report.verdict,undefined)
})

test('held changes never land, dependent jobs wait, retry uses a fresh attempt',async t => {
  const root = repo(t)
  enqueue(root,ticket('guard'))
  enqueue(root,ticket('next','guard'))
  const blocked = await run(root,{...config,protectedPaths:['private/**']},async input => {
    if (input.role === 'build') rmSync(join(input.cwd,'existing'))
    return good(input)
  })
  assert.equal(blocked.find(x=>x.id==='guard').state,'held')
  assert.equal(blocked.find(x=>x.id==='next').state,'queued')
  assert.equal(file(root,'existing'),'unchanged')
  retry(root,'guard')
  const ok = await run(root,config,good)
  assert.equal(ok.find(x=>x.id==='guard').attempt,2)
  assert.ok(ok.every(x=>x.state==='merged'),JSON.stringify(ok))
})

test('protected paths, missing review evidence, red checks and worker errors fail closed',async t => {
  const root = repo(t,{legacy:true})
  for (const id of ['secret','ungraded','red','broke']) enqueue(root,ticket(id))
  const cfg = {...config,maxRepairs:0,protectedPaths:['**/secr*'],
    check:[process.execPath,'-e','if(require("node:fs").existsSync("red")){console.log("private_check");process.exit(1)}']}
  const result = await run(root,cfg,async input => {
    const {ticket:{id},role} = input
    if (id === 'ungraded' && (input.phase ?? role) === 'review') return {text:' '}
    if (id === 'broke') throw Error('private_exception')
    return good(input)
  })
  for (const item of result) {
    assert.equal(item.state,['broke','ungraded'].includes(item.id) ? 'failed' : 'held',JSON.stringify(item))
    assert.ok(!existsSync(join(root,item.id)))
  }
  assert.match(result.find(t=>t.id==='secret').error,/Protected/)
  assert.match(result.find(t=>t.id==='red').error,/budget/)
  assert.doesNotMatch(JSON.stringify(result),/private_/)
  for (const [id,name] of [['red','0-check'],['broke','error']]) {
    const dir = join(root,'.factory/state/runs',id,'1')
    assert.match(file(dir,name+'.json'),/private_/)
    assert.doesNotMatch(file(dir,'events.jsonl'),/private_/)
    assert.ok(result.find(t=>t.id===id).error.includes(name+'.json'))
  }
})

test('reject dirty root and detect changes made while workers ran',async t => {
  const root = repo(t)
  enqueue(root,ticket('job'))
  writeFileSync(join(root,'existing'),'local')
  const [initial] = await run(root,config,good)
  assert.equal(initial.state,'held')
  assert.equal(file(root,'existing'),'local')
  writeFileSync(join(root,'existing'),'unchanged')
  retry(root,'job')
  const [late] = await run(root,config,async input => {
    if ((input.phase ?? input.role) === 'review') writeFileSync(join(root,'existing'),'new')
    return good(input)
  })
  assert.equal(late.state,'held')
  assert.equal(file(root,'existing'),'new')
  assert.ok(!existsSync(join(root,'job')))
})

test('integration-only failure leaves main untouched by rejected candidate',async t => {
  const root = repo(t)
  for (const id of ['alpha','beta']) enqueue(root,ticket(id))
  const result = await run(root,{...config,check:[process.execPath,'-e',
    'const fs=require("node:fs"); if (fs.existsSync("alpha") && fs.existsSync("beta"))process.exit(1)']},good)
  assert.equal(result.filter(t=>t.state==='merged').length,1)
  assert.equal(result.find(t=>t.state==='held')?.error,'Integration check failed')
  assert.notEqual(existsSync(join(root,'alpha')),existsSync(join(root,'beta')))
})

test('watch accepts late jobs, rejects competing coordinator, then releases lock',async t => {
  const root = repo(t)
  const control = new AbortController()
  const running = run(root,{...config,pollMs:10},good,{watch:true,signal:control.signal})
  await assert.rejects(run(root,config,good),/coordinator/)
  enqueue(root,ticket('late'))
  const stop = setInterval(()=>{if (status(root)[0].state==='merged')control.abort()},25)
  const timeout = setTimeout(()=>control.abort(),15000)
  t.after(()=>{clearInterval(stop);clearTimeout(timeout)})
  const [item] = await running
  assert.equal(item.state,'merged',item.error)
  await run(root,config,good)
})

test('dead coordinator recovery reconciles the fast-forward checkpoint without replay',async t => {
  const root = repo(t,{legacy:true})
  const state = join(root,'.factory/state')
  enqueue(root,ticket('landed'))
  const [landed]=await run(root,config,good)
  assert.equal(landed.state,'merged')
  writeFileSync(join(state,'queue','landed.json'),JSON.stringify({...landed,state:'running',stage:'fast-forward'}))
  for (const id of ['interrupted','unverified']) {
    const item = enqueue(root,ticket(id))
    Object.assign(item,{state:'running',attempt:1})
    if (id==='unverified') item.target=landed.target
    writeFileSync(join(state,'queue',id+'.json'),JSON.stringify(item))
  }
  symlinkSync('2147483647-dead',join(state,'coordinator.lock'))
  let count = 0
  const result = await run(root,config,() => { count++ })
  assert.equal(count,0)
  assert.equal(result.find(t=>t.id==='landed').state,'merged')
  assert.equal(result.find(t=>t.id==='interrupted').state,'failed')
  assert.equal(result.find(t=>t.id==='unverified').state,'failed')
  assert.match(result.find(t=>t.id==='interrupted').error,/interrupted/)
  assert.throws(()=>retry(root,'landed'))
})

test('timeout kills checks and never sends failing changes for approval',async t => {
  const root = repo(t,{legacy:true})
  enqueue(root,ticket('slow'))
  const roles = []
  const [item] = await run(root,{...config,maxRepairs:0,checkTimeoutMs:100,
    check:[process.execPath,'-e','setTimeout(()=>{},30000)']},input=>{
      roles.push(input.role)
      return good(input)
    })
  assert.equal(item.state,'held')
  assert.deepEqual(roles,['spec','spec','tech','review','build'])
  assert.equal(JSON.parse(file(root,'.factory/state/runs/slow/1/0-check.json')).timedOut,true)
})

test('reviewer edits and symlink additions cannot reach main',async t => {
  const root = repo(t)
  enqueue(root,ticket('changed'))
  enqueue(root,ticket('linked'))
  const result = await run(root,config,async input => {
    if ((input.phase ?? input.role) === 'review') writeFileSync(join(input.cwd,'existing'),'reviewer')
    if (input.role==='build' && input.ticket.id==='linked') {
      symlinkSync('../private',join(input.cwd,'leak'))
    }
    return good(input)
  })
  assert.ok(result.every(t=>t.state==='held'), JSON.stringify(result))
  assert.match(result.find(t=>t.id==='changed').error,/Unexpected edits/)
  assert.match(result.find(t=>t.id==='linked').error,/type change/)
  assert.equal(file(root,'existing'),'unchanged')
})

test('empty build holds the original workspace before committing or checking',async t => {
  const root = repo(t,{legacy:true})
  enqueue(root,ticket('empty'))
  const roles = []
  let work
  const [item] = await run(root,config,async input => {
    const {role,cwd} = input
    roles.push(role)
    work = cwd
    return specReply(input) ?? {text:role + ' evidence'}
  })
  assert.equal(item.state,'held')
  assert.match(item.error,/^NO_CHANGES: build .*工作树/)
  assert.deepEqual(roles,['spec','spec','tech','review','build'])
  assert.equal(git(work,'rev-parse','HEAD'),item.base)
  assert.equal(git(root,'rev-parse',item.branch),item.base)
  assert.equal(item.head,undefined)
  const out = join(root,'.factory/state/runs/empty/1')
  assert.match(file(out,'workspaces.jsonl'),/"state":"retained"/)
  assert.ok(!existsSync(join(out,'0-check.json')))
})

for (const revert of [false,true]) {
  test('failed check then repair ' + (revert ? 'reverting the entire delivery' : 'with no changes') +
    ' holds the first candidate without another commit or inspection',async t => {
    const root = repo(t,{legacy:true})
    enqueue(root,ticket('red'))
    const roles = []
    let work, candidate
    const [item] = await run(root,{...config,check:[process.execPath,'-e','process.exit(1)']},async input => {
      roles.push(input.role)
      if ((input.phase ?? input.role) === 'repair') {
        work = input.cwd
        candidate = input.head
        if (revert) rmSync(join(work,'red'))
      }
      return good(input)
    })
    assert.equal(item.state,'held',item.error)
    assert.match(item.error,revert ? /^NO_CHANGES: repair .*基线/ : /^NO_CHANGES: repair .*反馈/)
    assert.deepEqual(roles,['spec','spec','tech','review','build','repair'])
    assert.equal(git(root,'rev-parse','HEAD'),item.base)
    assert.equal(item.head,candidate)
    assert.equal(git(work,'rev-parse','HEAD'),candidate)
    assert.equal(git(root,'rev-parse',item.branch),candidate)
    assert.equal(git(root,'rev-list','--count',item.base + '..' + candidate),'1')
    assert.equal(git(root,'show',candidate + ':red'),'done')
    assert.equal(existsSync(join(work,'red')),!revert)
    const out = join(root,'.factory/state/runs/red/1')
    const check = JSON.parse(file(out,'0-check.json'))
    assert.equal(check.head,candidate)
    assert.equal(check.ok,false)
    assert.equal(JSON.parse(file(out,'1-repair.json')).head,candidate)
    assert.match(file(out,'workspaces.jsonl'),/"state":"retained"/)
    assert.ok(!existsSync(join(out,'1-check.json')))
    assert.ok(!existsSync(join(out,'error.json')))
  })
}

test('test failures are repaired before a new independent review',async t => {
  const root = repo(t)
  enqueue(root,ticket('red'))
  const roles = []
  const [item] = await run(root,{...config,check:[process.execPath,'-e',
    'if (require("node:fs").readFileSync("red","utf8")!=="green")process.exit(1)']},async input => {
    roles.push(input.role)
    if ((input.phase ?? input.role) === 'repair') {
      assert.match(input.feedback,/Check failed/)
      writeFileSync(join(input.cwd,'red'),'green')
    }
    if ((input.phase ?? input.role) === 'review') assert.equal(input.feedback,'')
    return good(input)
  })
  assert.equal(item.state,'merged',item.error)
  assert.equal(file(root,'red'),'green')
  assert.deepEqual(roles,['spec','spec','tech','review','build','repair','review'])
})

test('conflicting parallel edits are held in staging without dirtying main',async t => {
  const root = repo(t)
  for (const id of ['left','right']) enqueue(root,ticket(id))
  const result = await run(root,config,async input => {
    if (input.role==='build') writeFileSync(join(input.cwd,'existing'),input.ticket.id)
    return good(input)
  })
  const winner = result.find(t=>t.state==='merged')
  const held = result.find(t=>t.state==='held')
  assert.ok(winner && held,JSON.stringify(result))
  assert.match(held.error,/Integration conflict/)
  assert.equal(file(root,'existing'),winner.id)
  assert.equal(git(root,'status','--porcelain'),'')
})

test('late jobs take their base after the integration already in progress', async t => {
  const root = repo(t)
  enqueue(root,ticket('first'))
  const control = new AbortController()
  // Keep the first integration open while the coordinator claims a second job.
  const check = [process.execPath,'-e',`
    const fs = require('node:fs'), path = require('node:path')
    if (path.basename(process.cwd()) === 'integration' && !fs.existsSync('late')) {
      const timer = setInterval(() => {
        if (fs.existsSync('../../../late/1/events.jsonl')) clearInterval(timer)
      }, 10)
    }
  `]
  const monitor = setInterval(() => {
    const jobs = status(root)
    if (jobs.length === 1 && jobs[0].stage === 'integration-check') enqueue(root,ticket('late'))
    if (jobs.length === 2 && jobs.every(j => !['queued','running','merge-queued'].includes(j.state))) control.abort()
  },10)
  const timer = setTimeout(() => control.abort(),15000)
  t.after(() => {clearInterval(monitor); clearTimeout(timer)})
  const [first,late] = await run(root,{...config,check,pollMs:10,checkTimeoutMs:5000},good,
    {watch:true,signal:control.signal})
  assert.equal(first.state,'merged',first.error)
  assert.equal(late.state,'merged',late.error)
  assert.equal(late.base,first.target)
})

test('candidate and integration checks receive basic environment and explicitly allowed keys only',async t => {
  const root = repo(t)
  for (const key of ['FACTORY_TEST_PRIVATE_KEY','FACTORY_TEST_VISIBLE_KEY']) {
    const original = process.env[key]
    process.env[key] = 'sentinel'
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original })
  }
  for (const checkEnv of ['*',['PATH=*'],[true]]) {
    await assert.rejects(run(root,{...config,checkEnv},good),/Invalid engine config/)
  }
  enqueue(root,ticket('env'))
  const check = [process.execPath,'-e',`
    const env = process.env
    if (env.FACTORY_WORKER !== '1' || !env.PATH || env.FACTORY_TEST_PRIVATE_KEY || env.FACTORY_TEST_VISIBLE_KEY !== 'sentinel') process.exit(1)
  `]
  const [item] = await run(root,{...config,check,checkEnv:['FACTORY_TEST_VISIBLE_KEY']},good)
  assert.equal(item.state,'merged',item.error)
})
