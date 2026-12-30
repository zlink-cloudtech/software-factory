import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {control,pipelinePolicy} from '../src/pipelines.mjs'
import {specReply} from './worker-fixture.mjs'

const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}
const git = (cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const key = n=>'gh:org/repo#'+n
const issue = number=>({key:key(number),number,title:'Feature '+number,body:'Goal: export\nScope: page\nAcceptance: all columns',
  provider:'gh',type:'feat',team:'web',capabilities:['js'],ready:true,generation:String(100+number),
  priority:2,revision:'a'.repeat(64),dependsOn:[]})
function settings() {
  return {baseBranch:'main',issues:{provider:'gh'},workspaceProvider:'git',maxRepairs:0,
    check:[process.execPath,'-e','if (!require("node:fs").existsSync("feature")) process.exit(1)'],
    delivery:{mode:'pull-request',autoMerge:true},
    pipelines:{provider:'gh',repository:'org/repo',operators:['tester'],readiness:'manual',
      teams:[{name:'web',agent:'codex',capacity:1,capabilities:['js']}]}}
}

// All platform operations are injected. Git, SQLite, worktrees, checks and
// transport of the final Git objects exercise the real coordinator paths.
function fixture(t,rows=[issue(1)]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'factory-pipelines-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  git(root,'init','-b','main')
  git(root,'config','user.name','Factory test')
  git(root,'config','user.email','test@example.invalid')
  git(root,'config','commit.gpgsign','false')
  git(root,'config','core.hooksPath','/dev/null')
  git(root,'remote','add','origin','https://github.com/org/repo.git')
  git(root,'commit','--allow-empty','-m','base')
  const config = settings()
  const f = {root,base:git(root,'rev-parse','main'),config,rows,published:[],labels:[],changes:[],reports:[],roles:[],receipts:[]}
  const options = {
    exec:()=>assert.fail('Unexpected platform request'),
    scan:async()=>structuredClone(rows.filter(r=>r.ready || r.closed)),
    read:async(_,config,n)=>structuredClone(rows.find(r=>r.number===n)),
    sync:async(_,config,item,status)=>{
      f.changes.push([item.number,status])
      if (status === 'merged') Object.assign(rows.find(r=>r.number===item.number),{ready:false,generation:'',closed:true})
    },
    label:async(_,config,pr)=>{ f.labels.push(pr) },
    publish:({action,cwd,item,baseBranch})=>{
      assert.equal(action,'open')
      assert.equal(cwd,root)
      assert.equal(baseBranch,'main')
      assert.equal(git(root,'rev-parse',item.head+'^'),item.prBase)
      assert.equal(git(root,'show',item.head+':feature'),item.id)
      const number = 21+f.published.length
      f.published.push({...item,number})
      return {number,url:'https://github.com/org/repo/pull/'+number}
    },
    deliver:async(_,store,config,guards)=>{
      f.guards = guards
      return structuredClone(f.receipts)
    },
    invokeFor:(settings,team)=>async input=>{
      assert.equal(settings.runner,'codex')
      assert.equal(team.name,'web')
      f.roles.push(input.role)
      if (input.role==='build') writeFileSync(join(input.cwd,'feature'),input.ticket.id)
      if (input.role==='review') {
        assert.equal(JSON.parse(input.checks).ok,true)
        f.reviewed?.()
      }
      return specReply(input) ?? {text:input.role+' evidence'}
    }
  }
  f.options = options
  f.restart = ()=>control(root,config,options)
  f.tick = ()=>f.restart().start({once:true,report:row=>f.reports.push(row)})
  f.status = n=>f.restart().status().find(job=>job.key===key(n))
  f.confirm = ()=>{
    const {number,head} = f.published[0]
    return {number,head,status:'merged',mergeCommit:head}
  }
  return f
}

test('restart reuses publication, only confirmed matching merge releases dependent work',operator,async t=>{
  const f = fixture(t,[issue(1),{...issue(2),priority:0,dependsOn:[key(1)]}])
  await f.tick()
  assert.deepEqual(f.roles,['tech','build','review'])
  assert.equal(f.status(1).state,'candidate')
  assert.equal(f.status(1).pr,21)
  assert.equal(f.status(2).state,'queued')
  assert.equal(git(f.root,'rev-parse','main'),f.base)
  assert.deepEqual(f.changes,[[1,'in-progress'],[1,'in-review']])
  const {id,head} = f.published[0]
  assert.equal(f.labels[0].branch,'factory/'+id+'-'+head.slice(0,12))
  assert.equal(f.labels[0].head,head)
  await f.tick()
  assert.equal(f.published.length,1)
  const resumed = {labels:f.labels.length,changes:structuredClone(f.changes)}
  const receipt = f.confirm()
  f.receipts = [{...receipt,status:'queued'},{...receipt,head:'c'.repeat(40)},{...receipt,mergeCommit:''}]
  await f.restart().deliver()
  assert.equal(f.status(1).state,'candidate')
  assert.equal(f.status(2).state,'queued')
  assert.equal(await f.guards.beforeSubmit(receipt),true)
  assert.equal(await f.guards.beforeSubmit({...receipt,head:'c'.repeat(40)}),false)
  f.receipts = [receipt,receipt]
  const [pending] = await f.restart().deliver()
  assert.equal(pending.sync,'awaiting-base')
  assert.equal(f.status(1).state,'candidate')
  assert.equal(f.status(2).state,'queued')
  assert.deepEqual(f.guards.tracked,[{number:21,head,sourceBranch:f.labels[0].branch}])
  git(f.root,'merge','--ff-only',head)
  await f.restart().deliver()
  await f.restart().deliver()
  assert.equal(f.status(1).state,'done')
  assert.equal(f.changes.filter(([,state])=>state==='merged').length,1)
  await f.tick()
  assert.equal(f.status(2).state,'candidate')
  assert.equal(f.status(2).pr,22)
  assert.equal(f.published.length,2)
  assert.equal(git(f.root,'rev-parse','main'),head)
  assert.equal(f.published[1].prBase,head)
  assert.deepEqual(f.reports,[])
  assert.deepEqual(resumed,{labels:1,changes:[[1,'in-progress'],[1,'in-review']]})
})

test('rechecks authorization after review and quarantines a missing grant on the next scan',operator,async t=>{
  const f = fixture(t)
  f.reviewed = ()=>Object.assign(f.rows[0],{ready:false,generation:''})
  await f.tick()
  assert.deepEqual(f.roles,['tech','build','review'])
  assert.equal(f.published.length,0)
  assert.equal(f.labels.length,0)
  await f.tick()
  const job = f.status(1)
  assert.equal(job.state,'quarantined')
  assert.throws(()=>f.restart().reconcile(job.key,'retry',job.fence))
  assert.throws(()=>f.restart().reconcile(job.key,'done',job.fence))
  assert.deepEqual(f.changes,[[1,'in-progress']])
})

test('failed label sync resumes from durable PR receipt and closure failures stay pending',operator,async t=>{
  const f = fixture(t)
  const {label,sync} = f.options
  f.options.label = async()=>{throw Error('private failure')}
  await f.tick()
  assert.equal(f.status(1).pr,21)
  assert.doesNotMatch(JSON.stringify(f.reports),/private failure/)
  assert.equal(f.changes.length,1)
  f.options.label = label
  await f.tick()
  assert.equal(f.published.length,1)
  assert.equal(f.labels.length,1)
  assert.equal(f.changes.at(-1)[1],'in-review')
  const job = f.status(1)
  assert.throws(()=>f.restart().reconcile(job.key,'retry',job.fence))
  f.receipts = [f.confirm()]
  git(f.root,'merge','--ff-only',f.published[0].head)
  f.options.sync = async()=>{throw Error('unavailable')}
  const [row] = await f.restart().deliver()
  assert.equal(row.sync,'pending')
  assert.equal(f.status(1).state,'candidate')
  f.options.sync = sync
  await f.restart().deliver()
  assert.equal(f.status(1).state,'done')
})

test('scheduler excludes concurrent coordinators and quarantines failed builds until explicit recovery',operator,async t=>{
  const f = fixture(t)
  const started = Promise.withResolvers(), proceed = Promise.withResolvers()
  const {scan,invokeFor} = f.options
  f.options.scan = async()=>{ started.resolve(); await proceed.promise; return scan() }
  f.options.invokeFor = ()=>async()=>{ throw Error('private failure') }
  const active = f.tick()
  await started.promise
  try { await assert.rejects(f.restart().scanOnce(),/coordinator/) }
  finally { proceed.resolve(); await active }
  const failed = f.status(1)
  assert.equal(failed.state,'quarantined')
  assert.deepEqual(f.changes,[[1,'in-progress'],[1,'blocked']])
  assert.throws(()=>f.restart().reconcile(failed.key,'retry',failed.fence+1))
  f.options.invokeFor = invokeFor
  await f.tick()
  assert.equal(f.published.length,0)
  f.restart().reconcile(failed.key,'retry',failed.fence)
  await f.tick()
  assert.ok(f.status(1).fence>failed.fence)
  assert.equal(f.published.length,1)
})

test('requires explicit delivery opt-in and rejects provider mismatch and stale configuration',operator,async t=>{
  const f = fixture(t)
  const config = settings()
  config.issues.provider = 'glab'
  assert.throws(()=>pipelinePolicy(config))
  f.config.delivery.autoMerge = false
  await assert.rejects(f.restart().deliver())
  f.options.readConfig = ()=>({...f.config,baseBranch:'other'})
  await assert.rejects(f.restart().scanOnce(),/Configuration changed/)
  assert.equal(f.published.length,0)
})

test('authorization withdrawn during PR creation blocks labelling, merge and stale retry',operator,async t=>{
  const f = fixture(t)
  const {publish} = f.options
  f.options.publish = request=>{
    const pr = publish(request)
    Object.assign(f.rows[0],{ready:false,generation:''})
    return pr
  }
  await f.tick()
  assert.equal(f.published.length,1)
  assert.equal(f.status(1).pr,21)
  assert.equal(f.labels.length,0)
  assert.deepEqual(f.changes,[[1,'in-progress']])
  await f.restart().deliver()
  assert.equal(await f.guards.beforeSubmit(f.confirm()),false)
  await f.tick()
  const record = f.status(1)
  assert.equal(record.state,'quarantined')
  assert.throws(()=>f.restart().reconcile(record.key,'retry',record.fence))
  assert.equal(f.published.length,1)
})

test('non-matching capability and unapproved grants are never dispatched',operator,async t=>{
  const f = fixture(t,[{...issue(1),capabilities:['ios']},{...issue(2),team:'other'}])
  await f.tick()
  assert.deepEqual(f.roles,[])
  assert.deepEqual(f.changes,[])
  assert.equal(f.published.length,0)
  assert.equal(f.status(1).state,'queued')
  assert.equal(f.status(2).state,'queued')
  Object.assign(f.rows[0],{ready:false,generation:''})
  await f.restart().scanOnce()
  assert.equal(f.status(1).state,'held')
})

test('delivery rejects a stale read if an intervening tracker scan invalidated the fence',operator,async t=>{
  const f = fixture(t)
  await f.tick()
  const old = f.status(1)
  const {read} = f.options
  f.options.read = async(...args)=>{
    const snapshot = await read(...args)
    // The platform response was valid at request time. The independent
    // scheduler observes a newer authorization before the reply arrives.
    f.rows[0].generation = '999'
    await f.restart().scanOnce()
    return snapshot
  }
  await f.restart().deliver()
  assert.equal(await f.guards.beforeSubmit(f.confirm()),false)
  assert.equal(f.status(1).state,'quarantined')
  assert.ok(f.status(1).fence>old.fence)
})

test('remote worker sends the checked commit from a separate checkout without publishing',operator,async t=>{
  const f = fixture(t)
  const worker = realpathSync(mkdtempSync(join(tmpdir(),'factory-worker-clone-')))
  t.after(()=>rmSync(worker,{recursive:true,force:true}))
  git(worker,'clone','--no-local',f.root,'.')
  git(worker,'config','user.name','Factory worker')
  git(worker,'config','user.email','worker@example.invalid')
  git(worker,'config','commit.gpgsign','false')
  git(worker,'config','core.hooksPath','/dev/null')
  git(worker,'remote','set-url','origin','https://github.com/org/repo.git')
  const ready = Promise.withResolvers(), stop = new AbortController()
  const signal = AbortSignal.any([stop.signal,AbortSignal.timeout(30000)])
  const id = 'remote',token = 'temporary-local-test-worker'
  const remote = {workers:[{id,token,teams:f.config.pipelines.teams}],waitMs:0}
  f.config.delivery.autoMerge = false
  const coordinator = control(f.root,f.config,{...f.options,signal,invokeFor:assert.fail})
  const running = coordinator.start({remote,local:false,report:row=>{
    if (row.listening) ready.resolve('http://127.0.0.1:'+row.listening)
  }})
  try {
    const url = await Promise.race([ready.promise,running.then(()=>assert.fail('Server stopped before listening'))])
    const client = control(worker,f.config,{...f.options,signal,publish:assert.fail,label:assert.fail,sync:assert.fail})
    const result = await client.connect({id,token,url,once:true})
    assert.deepEqual(result,{key:key(1),state:'candidate'})
    assert.deepEqual(f.roles,['tech','build','review'])
  } finally {
    stop.abort()
    await running
  }
  await f.restart().start({once:true,local:false})
  assert.equal(f.published.length,1)
  assert.deepEqual(f.roles,['tech','build','review','review'])
  assert.equal(f.status(1).pr,21)
  assert.equal(git(worker,'rev-parse','main'),f.base)
  assert.equal(git(f.root,'rev-parse','main'),f.base)
  assert.equal(git(worker,'show',f.published[0].head+':feature'),f.published[0].id)
  assert.equal(git(f.root,'show',f.published[0].head+':feature'),f.published[0].id)
})

test('an independent review with a missing acceptance item cannot publish even after green checks',operator,async t=>{
  const f=fixture(t)
  f.config.pipelines.delivery={reviewEvidence:true}
  const original=f.options.invokeFor
  f.options.invokeFor=(settings,team)=>async input=>{
    const result=await original(settings,team)(input)
    if(input.role!=='review') return result
    return {text:JSON.stringify({head:input.head,coverage:[{id:'scope',status:'missing',evidence:'not implemented'}],findings:[]})}
  }
  await f.tick()
  assert.equal(f.status(1).state,'quarantined')
  assert.equal(f.published.length,0)
  assert.deepEqual(f.roles,['tech','build','review'])
})

test('business acceptance binds real results and manual evidence to the current PR, Issue and integration base',operator,async t=>{
  const row={...issue(1),body:'Goal: export\nScope: csv\n## Acceptance\n- AC1: exports orders\n- AC2: opens in the customer environment'}
  const f=fixture(t,[row])
  f.config.pipelines.delivery={reviewEvidence:true}
  const invoke=f.options.invokeFor
  f.options.invokeFor=(settings,team)=>async input=>{
    const result=await invoke(settings,team)(input)
    return input.role==='review' ? {text:JSON.stringify({head:input.head,findings:[],
      coverage:['AC1','AC2'].map(id=>({id,status:'verified',evidence:'Export test exited with code 1'}))})} : result
  }
  f.config.acceptanceChecks={[row.key]:{revision:row.revision,criteria:{
    AC1:[process.execPath,'-e','process.exit(1)']
  }}}
  await f.tick()
  const receipt=f.confirm(), {number,head}=receipt
  const sourceBranch=f.labels[0].branch
  const ref={number,head,base:f.base,sourceBranch}
  f.options.acceptanceRemote={read:async()=>({...ref,open:true}),baseTip:async()=>git(f.root,'rev-parse','main'),
    operatorIdentity:async()=>'tester'}
  await f.restart().deliver()
  const gate=()=>f.guards.acceptance(ref)
  assert.deepEqual(await gate(),{status:'needs-human',reason:'acceptance-missing',missing:['AC1','AC2'],revision:row.revision})
  const collect=details=>f.restart().accept(number,head,f.base,row.revision,details)
  assert.equal((await f.guards.acceptance(ref,{collect:true})).reason,'acceptance-failed')
  assert.deepEqual((await gate()).failed,['AC1'])
  await assert.rejects(collect({verified:['AC1'],reason:'attempted bypass'}),/manual acceptance IDs/)

  f.config.acceptanceChecks[row.key].criteria.AC1=[process.execPath,'-e',
    'if (!require("node:fs").readFileSync("feature","utf8").startsWith("issue-1-")) process.exit(1)']
  await f.restart().deliver()
  assert.equal((await gate()).reason,'acceptance-missing')
  assert.deepEqual((await collect()).missing,['AC2'])
  assert.equal((await collect({verified:['AC2'],reason:'Opened the exported order file in the fixture viewer.'})).status,'verified')
  assert.equal((await gate()).status,'verified')
  assert.equal((await f.guards.acceptance({...ref,head:'b'.repeat(40)})).reason,'acceptance-stale')
  assert.equal((await f.guards.acceptance({...ref,queue:true})).reason,'acceptance-merge-queue')
  row.revision='c'.repeat(64)
  await assert.rejects(collect(),/Issue or base changed|current PR head and Issue revision/)
  row.revision='a'.repeat(64)
  git(f.root,'commit','--allow-empty','-m','base moved')
  const latest=git(f.root,'rev-parse','main')
  assert.equal((await gate()).reason,'acceptance-stale')
  assert.equal((await f.guards.acceptance({...ref,base:latest})).reason,'acceptance-missing')
  git(f.root,'merge','--no-ff','--no-edit',head)
  const mergeCommit=git(f.root,'rev-parse','main')
  f.receipts=[{...receipt,base:latest,mergeCommit}]
  const [pending]=await f.restart().deliver()
  assert.equal(pending.sync,'awaiting-acceptance')
  assert.equal(f.status(1).state,'candidate')
  f.options.acceptanceRemote.read=async()=>({...ref,open:false,mergeCommit})
  await f.restart().accept(number,head,latest,row.revision,{verified:['AC2'],reason:'Replayed against the actual merged tree.'})
  await f.restart().deliver()
  assert.equal(f.status(1).state,'done')
})
