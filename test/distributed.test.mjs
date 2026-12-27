import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {control} from '../src/pipelines.mjs'
import {storage,readTickets} from '../src/storage.mjs'
import {scheduler} from '../src/scheduler.mjs'
import {specReply} from './worker-fixture.mjs'

const git = (cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const operator = {skip:'FACTORY_ROLE' in process.env || 'FACTORY_WORKER' in process.env,timeout:20000}
const teams = [{name:'backend',agent:'codex',capacity:1,capabilities:['node']}]
const id = 'station-1', token = 'synthetic-loopback-worker-credential'
const key = 'gh:org/repo#42'

async function setup(t,coordinatorSettings={}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'factory-distributed-')))
  const serverStop = new AbortController(), workerStop = new AbortController()
  let running
  t.after(async()=>{
    workerStop.abort()
    serverStop.abort()
    try { await running } finally { rmSync(dir,{recursive:true,force:true}) }
  })
  const root = join(dir,'coordinator'), clone = join(dir,'worker')
  mkdirSync(root)
  git(root,'init','-b','main')
  git(root,'-c','core.hooksPath=/dev/null','-c','user.name=Test','-c','user.email=test@example.invalid',
    'commit','--allow-empty','--no-gpg-sign','-m','base')
  git(dir,'clone','--no-local',root,clone)
  git(clone,'config','user.name','Test')
  git(clone,'config','user.email','test@example.invalid')
  git(clone,'config','core.hooksPath','/dev/null')
  const base = git(root,'rev-parse','HEAD')
  const config = {baseBranch:'main',workspaceProvider:'git',maxRepairs:0,
    check:[process.execPath,'-e','if(require("fs").readFileSync("result","utf8")!=="implemented")process.exit(1)'],
    issues:{provider:'gh'},delivery:{mode:'pull-request'},
    pipelines:{provider:'gh',repository:'org/repo',operators:['tester'],readiness:'manual',teams}}
  const ready = {name:'factory:ready'}
  const row = {number:42,id:101,title:'Export summary',state:'open',html_url:'https://github.com/org/repo/issues/42',
    body:'Goal: export data\nScope: CSV\nAcceptance: columns match\nTeam: backend\nCapabilities: node',labels:[ready]}
  const state = {config,base,row,root,clone,workerStop,roles:[],published:[],labels:[],reports:[],unexpected:[]}

  // All tracker calls come from the coordinator. Exercise real authorization,
  // issue parsing and status writes, substituting only the platform transport.
  function exec(cmd,args,cwd,{input}) {
    assert.equal(cwd,root)
    assert.equal(cmd,'gh')
    const method = args[4], path = args[5].split('?')[0]
    if (path === 'graphql') return JSON.stringify({data:{repository:{issue:{...row,lastEditedAt:null}}}})
    if (path === 'repos/org/repo/issues') return JSON.stringify(row.labels.includes(ready)?[row]:[])
    if (path === 'repos/org/repo/issues/42/events') return JSON.stringify([{id:9,event:'labeled',label:ready,
      actor:{type:'User',login:'tester'},created_at:'2026-01-01T00:00:00Z'}])
    if (path === 'repos/org/repo/issues/42') return JSON.stringify(row)
    if (path === 'repos/org/repo/issues/42/labels' && method==='POST') {
      const [name] = JSON.parse(input).labels
      state.labels.push(name)
      row.labels.push({name})
      return '[]'
    }
    if (path.startsWith('repos/org/repo/issues/42/labels/') && method==='DELETE') {
      row.labels = row.labels.filter(l=>l.name!==decodeURIComponent(path.split('/').at(-1)))
      return '[]'
    }
    state.unexpected.push(path)
    throw Error('Unexpected platform call')
  }
  const coordinator = control(root,{...config,...coordinatorSettings},{signal:serverStop.signal,exec,
    invokeFor:()=>async input=>{
      assert.equal(input.role,'review')
      assert.equal(JSON.parse(input.checks).ok,true)
      assert.equal(git(input.cwd,'rev-parse','--path-format=absolute','--git-common-dir'),join(root,'.git'))
      assert.equal(git(input.cwd,'rev-parse','HEAD'),state.head)
      state.verified = true
      return {text:'coordinator evidence'}
    },
    publish({cwd,item,action}) {
      assert.equal(cwd,root)
      assert.equal(action,'open')
      assert.equal(git(cwd,'rev-parse',item.head+'^'),base)
      assert.equal(git(cwd,'show',item.head+':result'),'implemented')
      assert.equal(state.verified,true)
      state.published.push(item)
      return {number:50,url:'https://github.com/org/repo/pull/50'}
    },
    label:async (cwd,settings,pr)=>{
      assert.equal(cwd,root)
      assert.equal(pr.head,state.published[0].head)
      state.labeled = pr
    }})
  const worker = control(clone,config,{signal:workerStop.signal,exec:assert.fail,
    invokeFor(settings,team) {
      assert.equal(settings.runner,'codex')
      assert.deepEqual(team,teams[0])
      return async input=>{
        state.roles.push(input.role)
        assert.equal(git(input.cwd,'rev-parse','--path-format=absolute','--git-common-dir'),join(clone,'.git'))
        assert.notEqual(input.cwd,clone)
        assert.equal(input.ticket.body,row.body)
        assert.ok(!JSON.stringify(input).includes(token))
        if (input.role==='tech') return specReply(input)
        if (input.role==='build') {
          state.work = input.cwd
          assert.equal(git(input.cwd,'rev-parse','HEAD'),base)
          await state.onBuild?.(input)
          writeFileSync(join(input.cwd,'result'),'implemented')
        } else if (input.role==='review') {
          assert.notEqual(input.cwd,state.work)
          assert.equal(JSON.parse(input.checks).ok,true)
          assert.equal(git(input.cwd,'rev-parse','HEAD'),input.head)
          state.head = input.head
        }
        return {text:'offline evidence'}
      }
    }})
  const listening = Promise.withResolvers()
  running = coordinator.start({local:false,remote:{workers:[{id,teams,token}],waitMs:0},
    report:record=>{
      if (record.listening) listening.resolve('http://127.0.0.1:'+record.listening)
      state.reports.push(record)
    }})
  running.catch(listening.reject)
  const url = await listening.promise
  const connect = options=>worker.connect({url,id,token,once:true,...options})
  const stop = async()=>{serverStop.abort();await running}
  return Object.assign(state,{connect,coordinator,stop,queue:scheduler(storage(root))})
}

test('independent clones exchange one checked commit over loopback, only the coordinator can publish',operator,async t=>{
  const s = await setup(t)
  await assert.rejects(s.connect({token:token+'wrong'}),/authentication/)
  assert.deepEqual(s.roles,[])
  const receipt = await s.connect().catch(error=>{
    const [attempt] = readTickets(storage(s.clone))
    assert.fail(error.message+' at '+(attempt?.stage ?? 'claim')+' ('+(attempt?.state ?? 'not started')+')')
  })
  assert.deepEqual(receipt,{key,state:'candidate'})
  assert.deepEqual(s.roles,['tech','build','review'])
  assert.equal(await s.connect(),null)
  for (let i=0;i<120 && !s.labels.includes('factory:in-review');i++) await sleep(50)
  await s.stop()
  assert.deepEqual(s.unexpected,[])
  assert.deepEqual(s.labels,['factory:in-progress','factory:in-review'])
  assert.equal(s.published.length,1)
  assert.equal(s.published[0].head,s.head)
  assert.equal(s.labeled.number,50)
  const [candidate] = s.queue.list()
  assert.equal(candidate.workerId,id)
  assert.equal(candidate.result.pr.head,s.head)
  assert.equal(candidate.state,'candidate')
  assert.ok(!JSON.stringify([s.reports,s.coordinator.status(),candidate]).includes(token))
  assert.equal(git(s.root,'cat-file','commit',s.head),git(s.clone,'cat-file','commit',s.head))

  // The replacement generation has no active receipt. Its predecessor must
  // never become eligible as an unrelated, externally authored pull request.
  const revoked = s.queue.upsert({...candidate.issue,ready:false,generation:''})
  s.coordinator.reconcile(key,'cancel',revoked.fence)
  s.queue.upsert({...candidate.issue,generation:'new-grant'})
  const delivery = control(s.root,{...s.config,delivery:{mode:'pull-request',autoMerge:true}},{
    exec:assert.fail,read:assert.fail,deliver:async (_,store,config,{beforeSubmit})=>{
      assert.equal(await beforeSubmit({number:50,head:s.head,sourceBranch:'renamed'}),false)
      assert.equal(await beforeSubmit({number:51,head:s.head,sourceBranch:'external'}),true)
      return []
    }
  })
  await delivery.deliver()
  for (const cwd of [s.clone,s.root]) {
    assert.equal(git(cwd,'rev-parse','HEAD'),s.base)
    assert.equal(git(cwd,'worktree','list','--porcelain').split('worktree ').length,2)
    assert.equal(existsSync(join(cwd,'result')),false)
  }
})

test('revoking Ready during a remote build fences completion and leaves nothing to publish',operator,async t=>{
  const s = await setup(t)
  let interrupted = false
  s.onBuild = async ({signal})=>{
    s.row.labels = s.row.labels.filter(l=>l.name!=='factory:ready')
    await s.coordinator.scan()
    try { await sleep(5000,undefined,{signal}) }
    finally { interrupted = signal.aborted }
  }
  await assert.rejects(s.connect({heartbeatMs:500}),/lease failed/)
  await s.stop()
  assert.equal(interrupted,true)
  assert.deepEqual(s.roles,['tech','build'])
  const [record] = s.queue.list()
  assert.equal(record.state,'quarantined')
  assert.equal(record.result,null)
  assert.throws(()=>s.coordinator.reconcile(key,'retry',record.fence),/authorization/)
  assert.equal(s.coordinator.reconcile(key,'cancel',record.fence).state,'cancelled')
  assert.deepEqual(s.published,[])
  assert.deepEqual(s.labels,['factory:in-progress'])
})

test('worker cancellation quarantines the lease without starting a second build',operator,async t=>{
  const s = await setup(t)
  s.onBuild = input=>{
    s.workerStop.abort()
    input.signal.throwIfAborted()
  }
  assert.equal(await s.connect(),null)
  await s.stop()
  assert.deepEqual(s.roles,['tech','build'])
  assert.equal(s.queue.list()[0].state,'quarantined')
  assert.deepEqual(s.published,[])
  assert.equal(git(s.clone,'rev-parse','main'),s.base)
})

test('a worker on a different base is isolated before invoking a role',operator,async t=>{
  const s = await setup(t)
  git(s.clone,'commit','--allow-empty','--no-gpg-sign','-m','different base')
  await assert.rejects(s.connect(),/lease failed/)
  await s.stop()
  assert.equal(s.queue.list()[0].state,'quarantined')
  assert.deepEqual(s.roles,[])
  assert.deepEqual(s.published,[])
})

test('the coordinator independently rejects a change allowed by the remote checkout',operator,async t=>{
  const s = await setup(t,{protectedPaths:['result']})
  assert.deepEqual(await s.connect(),{key,state:'candidate'})
  for (let i=0;i<120 && !s.reports.some(r=>r.status==='publication-held');i++) await sleep(50)
  await s.stop()
  assert.ok(s.reports.some(r=>r.key===key && r.status==='publication-held'))
  assert.equal(s.queue.list()[0].result.pr,undefined)
  assert.deepEqual(s.published,[])
  assert.deepEqual(s.labels,['factory:in-progress'])
  assert.equal(git(s.root,'rev-parse','HEAD'),s.base)
})

test('a passing worker receipt cannot replace failing coordinator checks',operator,async t=>{
  const s = await setup(t,{check:[process.execPath,'-e','process.exit(1)']})
  assert.deepEqual(await s.connect(),{key,state:'candidate'})
  for(let i=0;i<220 && s.coordinator.status()[0]?.state!=='quarantined';i++) await sleep(50)
  const [job] = s.queue.list()
  assert.match(job.result.check,/^[0-9a-f]{64}$/)
  assert.match(job.result.review,/^[0-9a-f]{64}$/)
  assert.equal(job.state,'quarantined')
  assert.equal(job.reason,'verification')
  assert.deepEqual(s.published,[])
  assert.equal(s.verified,undefined)
})
