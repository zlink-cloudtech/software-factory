import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {deliveryScan,verifyRepair} from '../src/delivery.mjs'

test.beforeEach(t=>{
  const env = process.env
  process.env = {}
  t.after(()=>{process.env=env})
  t.mock.method(globalThis,'fetch',async ()=>{throw Error('unexpected network request')})
})

const head='a'.repeat(40),base='b'.repeat(40),mergeCommit='c'.repeat(40)
const label = {name:'factory:merge'}
function fixture(t,provider='gh') {
  const dir = fs.mkdtempSync(join(tmpdir(),'delivery-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const config = {baseBranch:'main',pipelines:{provider,repository:'org/repo',operators:['ops'],
    delivery:{escalation:'none'}},approval:{provider:'decisionsApi',model:'model'}}
  const state = {writes:[],unknown:[],dir,config,options:{},calls:[]}
  async function exec(cmd,args) {
    const [api,flag,host,verb,method,path,...fields] = args
    assert.deepEqual([cmd,api,flag,host,verb],[provider,'api','--hostname',
      provider==='gh'?'github.com':'gitlab.com','--method'])
    const url = path.replace(/^(repos\/org\/repo|projects\/org%2Frepo)/,'').split('?')[0]
    state.calls.push(url)
    if (method==='PUT' || (method==='POST' && (provider==='glab' || url.startsWith('/actions/') || fields[1].startsWith('query=mutation')))) {
      state.writes.push({method,url,fields})
      return JSON.stringify(state.onWrite?.()??{})
    }
    if (url in state.responses) return JSON.stringify(await state.responses[url]())
    state.unknown.push(url)
    throw Error('unexpected test API')
  }
  state.exec = exec
  state.verify = (expected,options)=>verifyRepair(dir,config,expected,{exec,...state.options,...options})
  state.scan = async ()=>{
    const rows = await deliveryScan(dir,{dir},config,{exec,...state.options})
    assert.deepEqual(state.unknown,[])
    return rows[0]
  }
  return state
}

function gh(t,queue=false) {
  const s = fixture(t)
  const pr = s.pr = {number:7,node_id:'pr7',state:'open',draft:false,merged:false,labels:[label],
    mergeable:true,mergeable_state:'clean',changed_files:1,auto_merge:null,body:null,user:{login:'dev'},
    base:{repo:{full_name:'org/repo'},ref:'main',sha:base},head:{repo:{full_name:'org/repo'},ref:'feature',sha:head}}
  const connection = () => ({nodes:[],pageInfo:{hasNextPage:false}})
  const node = s.node = {headRefOid:head,baseRefOid:base,isMergeQueueEnabled:queue,isInMergeQueue:false,mergeQueueEntry:{id:'owned',enqueuer:{login:'service'}},
    reviewThreads:connection(),latestOpinionatedReviews:connection(),reviewDecision:null,
    commits:{nodes:[{commit:{oid:head,statusCheckRollup:{state:'SUCCESS'}}}]}}
  s.events = [{id:1,actor:{login:'ops',type:'User'},event:'labeled',label}]
  s.files = [{filename:'lib/feature.js',patch:'secret',changes:8}]
  s.responses = {
    '':()=>({full_name:'org/repo',default_branch:'main'}),
    '/branches/feature':()=>({name:'feature',protected:false,commit:{sha:head}}),
    '/pulls':()=>pr.merged?[]:[pr],'/pulls/7':()=>pr,'/issues/7/events':()=>s.events,
    graphql:()=>({data:{viewer:{login:'service'},node}}),
    '/rules/branches/main':()=>[
      {type:'pull_request',ruleset_id:11,parameters:{required_approving_review_count:s.count??0}},
      {type:'required_status_checks',ruleset_id:11,parameters:{strict_required_status_checks_policy:!queue,
        required_status_checks:[{context:'ci',integration_id:9}]}},
      ...(queue?[{type:'merge_queue',ruleset_id:11}]:[])],
    '/rulesets/11':()=>({id:11,target:'branch',enforcement:'active',bypass_actors:[]}),
    ['/commits/'+head+'/check-runs']:()=>({total_count:1,check_runs:[
      {name:'ci',app:{id:9},head_sha:head,status:'completed',conclusion:s.conclusion??'success'}]}),
    '/branches/main':()=>({commit:{sha:pr.base.sha},name:'main',protected:true}),
    '/pulls/7/files':()=>s.files
  }
  s.approve = (login='reviewer',oid=head)=>{
    node.reviewDecision='APPROVED'
    node.latestOpinionatedReviews.nodes=[{author:{login,__typename:'User'},commit:{oid},
      authorAssociation:'MEMBER',state:'APPROVED'}]
  }
  s.merge = ()=>Object.assign(pr,{state:'closed',merged:true,merge_commit_sha:mergeCommit})
  return s
}

test('lost GitHub response is reconciled after restart, with no write retry',async t=>{
  const s = gh(t)
  s.onWrite=()=>{throw Object.assign(Error('private'),{code:'ETIMEDOUT'})}
  assert.equal((await s.scan()).status,'reconciling')
  assert.equal((await s.scan()).status,'reconciling')
  s.merge()
  assert.deepEqual(await s.scan(),{number:7,head,base,status:'merged',mergeCommit})
  assert.equal((await s.scan()).status,'merged')
  assert.deepEqual(s.writes,[{url:'/pulls/7/merge',method:'PUT',fields:['-f','sha='+head]}])
})

test('GitHub queue takes precedence and is confirmed remotely',async t=>{
  const s = gh(t,true)
  s.onWrite=()=>{s.node.isInMergeQueue=true}
  assert.equal((await s.scan()).status,'queued')
  assert.equal((await s.scan()).status,'queued')
  s.merge()
  assert.equal((await s.scan()).status,'merged')
  assert.equal(s.writes.length,1)
  assert.equal(s.writes[0].url,'graphql')
  assert.ok(s.writes[0].fields.includes('head='+head))
})

test('factory source changes require independent review while protected controls remain blocked',async t=>{
  const policy=JSON.parse(fs.readFileSync(new URL('../.factory/config.json',import.meta.url),'utf8'))
  const s=gh(t)
  Object.assign(s.config,{merge:policy.merge,protectedPaths:policy.protectedPaths})
  for (const file of ['bin/factory.mjs','src/engine.mjs','src/backlog.mjs','src/issues.mjs','src/planning.mjs',
    'src/clarification.mjs','src/spec-schema.mjs','src/invoke.mjs','src/contract.mjs']) {
    s.files[0].filename=file
    const result=await s.scan()
    assert.equal(result.status,'needs-human',file)
    assert.equal(result.reason,'human-path',file)
  }
  for (const [login,oid] of [['dev',head],['service',head],['reviewer',base]]) {
    s.approve(login,oid)
    assert.equal((await s.scan()).status,'needs-human')
  }
  s.approve()
  for (const file of ['.factory/config.json','.github/workflows/ci.yml','AGENTS.md','src/adapters/targets.mjs',
    'src/approval.mjs','src/merge-policy.mjs','src/pipelines.mjs','src/delivery.mjs','src/scheduler.mjs']) {
    s.files[0].filename=file
    assert.equal((await s.scan()).reason,'protected-path',file)
  }
  assert.equal(s.writes.length,0)
  s.files[0].filename='bin/factory.mjs'
  s.onWrite=s.merge
  assert.equal((await s.scan()).status,'merged')
})

test('decision sees counts only, escalation persists until an independent current approval',async t=>{
  const s = gh(t)
  s.config.pipelines.delivery.escalation='decision'
  let calls=0
  s.options.advice=async (policy,summary)=>{
    calls++
    assert.deepEqual(summary,{files:1,lines:8,binary:false,highRiskPath:false,largeChange:false,
      explicitHuman:false,checksPassed:true,manualMode:false})
    return {probability:calls===1?0.5:0}
  }
  assert.equal((await s.scan()).reason,'escalation')
  for (const [login,oid] of [['dev',head],['service',head],['reviewer',base]]) {
    s.approve(login,oid)
    assert.equal((await s.scan()).status,'needs-human')
  }
  s.approve()
  s.onWrite=s.merge
  assert.equal((await s.scan()).status,'merged')
  assert.equal(calls,1)
})

test('unavailable escalation is sticky, base and policy changes invalidate receipts',async t=>{
  const s = gh(t)
  s.config.pipelines.delivery.escalation='agent'
  let calls=0
  s.options.escalate=()=>{calls++; throw Error('private')}
  for (let i=0;i<2;i++) assert.equal((await s.scan()).reason,'unavailable')
  assert.equal(calls,1)
  s.node.baseRefOid=s.pr.base.sha='d'.repeat(40)
  await s.scan()
  s.config.merge={maxDiffLines:99}
  await s.scan()
  assert.equal(calls,3)
  assert.equal(s.writes.length,0)
})

test('machine gates and risky paths never delegate to an advisor',async t=>{
  for (const edit of [
    s=>{s.pr.draft=true},s=>{s.pr.head.repo.full_name='fork/repo'},
    s=>{s.pr.base.ref='different'},s=>{s.pr.head.sha=base},
    s=>{s.pr.body='Depends on: #7'},s=>{s.events[0].actor.login='unknown'},
    s=>{s.events.push({...s.events[0],id:2,event:'unlabeled'})},
    s=>{s.node.reviewThreads.nodes=[{isResolved:false}]},
    s=>{s.node.reviewDecision='CHANGES_REQUESTED'},s=>{s.count=1},
    s=>{s.responses['/rules/branches/main']=()=>[]},
    s=>{s.files[0].filename='package.json'},s=>{s.files[0].patch=null},
    s=>{s.files[0].changes=401},s=>{s.files[0].filename='.factory/settings.json'},
    s=>{s.pr.changed_files=2},s=>{s.node.commits.nodes[0].commit.statusCheckRollup=null}
  ]) {
    const s=gh(t)
    edit(s)
    s.config.pipelines.delivery.escalation='agent'
    let calls=0
    s.options.escalate=()=>{calls++;return {requiresHuman:false}}
    const row=await s.scan()
    assert.ok(['blocked','needs-human','waiting'].includes(row.status),String(edit))
    assert.equal(calls,0,String(edit))
    assert.equal(s.writes.length,0,String(edit))
  }
})

test('withdrawal during advice stops delivery, failures require separate repair grant',async t=>{
  const s=gh(t)
  s.config.pipelines.delivery.escalation='agent'
  s.options.escalate=()=>{s.pr.labels=[]; return {requiresHuman:false}}
  assert.equal((await s.scan()).reason,'label-revoked')
  const repair={name:'factory:repair'}
  s.pr.labels=[label,repair]
  s.conclusion='failure'
  s.node.commits.nodes[0].commit.statusCheckRollup.state='FAILURE'
  assert.equal((await s.scan()).repair,'suggested')
  s.events.push({...s.events[0],id:2,label:repair})
  assert.equal((await s.scan()).repair,'authorized')
  assert.equal(s.writes.length,0)
})

test('acceptance is rechecked before merge and absent acceptance leaves authorized repair reachable',async t=>{
  const s=gh(t)
  let calls=0
  s.options.acceptance=()=>{
    calls++
    return calls===1 ? {status:'verified'} : {status:'blocked',reason:'acceptance-failed'}
  }
  assert.equal((await s.scan()).reason,'acceptance-failed')
  assert.equal(s.writes.length,0)
  const repair={name:'factory:repair'}
  s.pr.labels.push(repair)
  s.events.push({...s.events[0],id:2,label:repair})
  s.conclusion='failure'
  s.node.commits.nodes[0].commit.statusCheckRollup.state='FAILURE'
  assert.equal((await s.scan()).repair,'authorized')
  assert.equal(calls,2)
  assert.equal(s.writes.length,0)
})

test('read retries are bounded and diagnostics stay private',async t=>{
  const s=gh(t)
  s.responses['/pulls']=()=>{throw Object.assign(Error('private'),{stderr:'private HTTP 503'})}
  assert.deepEqual(await s.scan(),{status:'blocked',reason:'infrastructure'})
  assert.equal(s.calls.length,3)
})

function gl(t,queue=false) {
  const s=fixture(t,'glab')
  const mr = s.mr = {iid:7,source_project_id:1,target_project_id:1,target_branch:'main',
    source_branch:'feature',sha:head,state:'opened',draft:false,description:null,labels:[label.name],
    head_pipeline:{sha:head,project_id:1,status:'success'},diff_refs:{base_sha:base,head_sha:head},
    merge_when_pipeline_succeeds:false,blocking_discussions_resolved:true,detailed_merge_status:'mergeable',
    has_conflicts:false,changes_count:'1',author:{id:2}}
  const repo = s.repo = {id:1,default_branch:'main',path_with_namespace:'org/repo',merge_trains_enabled:queue,
    merge_method:queue?'merge':'ff',only_allow_merge_if_pipeline_succeeds:true,
    allow_merge_on_skipped_pipeline:false,only_allow_merge_if_all_discussions_are_resolved:true}
  s.approvals = {iid:7,state:'opened',project_id:1,approved:true,approvals_left:0,approvals_required:0,approved_by:[]}
  s.responses = {
    '':()=>repo,'/merge_requests':()=>mr.state==='opened' && mr.labels.includes(label.name)?[mr]:[],'/merge_requests/7':()=>mr,
    '/merge_requests/7/resource_label_events':()=>[{id:1,label,action:'add',user:{username:'ops',state:'active',bot:false}}],
    '/merge_requests/7/diffs':()=>[{new_path:'lib/index.js',diff:'@@\n+A\n-B'}],
    '/merge_requests/7/approvals':()=>s.approvals,
    '/merge_requests/7/versions':()=>[{head_commit_sha:head,created_at:'2026-05-05T00:00:00Z'}],
    '/repository/branches/feature':()=>({name:'feature',protected:false,commit:{id:head}}),
    '/repository/branches/main':()=>({name:'main',protected:true,commit:{id:base}}),
    '/merge_trains/main':()=>s.queued?[{id:6,user:{id:3},merge_request:{iid:7}}]:[],
    '/approvals':()=>({reset_approvals_on_push:true}),user:()=>({id:3}),
    'users/4':()=>({id:4,bot:false,state:'active',username:'ops'})
  }
  s.merge = ()=>Object.assign(mr,{state:'merged',merged_at:'2026-01-01T00:00:00Z',merge_commit_sha:mergeCommit})
  return s
}

test('GitLab train uses a pinned head, confirms membership then confirms merge',async t=>{
  const s=gl(t,true)
  s.onWrite=()=>{s.queued=true}
  assert.equal((await s.scan()).status,'queued')
  assert.deepEqual(s.writes,[{url:'/merge_trains/merge_requests/7',method:'POST',fields:['-f','sha='+head]}])
  s.merge()
  assert.equal((await s.scan()).status,'merged')
})

test('GitLab manual review requires independent approval and strict fast-forward',async t=>{
  const s=gl(t)
  s.config.merge={mode:'manual'}
  s.approvals.approved_by=[{user:{id:2}},{user:{id:3}}]
  assert.equal((await s.scan()).status,'needs-human')
  s.approvals.approved_by.push({user:{id:4},approved_at:'2026-04-01T00:00:00Z'})
  assert.equal((await s.scan()).status,'needs-human')
  s.approvals.approved_by.at(-1).approved_at='2026-05-06T00:00:00Z'
  s.repo.merge_method='merge'
  assert.equal((await s.scan()).reason,'unprotected')
  s.repo.merge_method='ff'
  s.mr.blocking_discussions_resolved=false
  assert.equal((await s.scan()).reason,'blocking-feedback')
  s.mr.blocking_discussions_resolved=true
  s.onWrite=s.merge
  assert.equal((await s.scan()).status,'merged')
  assert.deepEqual(s.writes,[{url:'/merge_requests/7/merge',method:'PUT',fields:['-f','sha='+head]}])
})

test('delivery dependency needs a merged remote result against the same target',async t=>{
  const s=gh(t)
  s.pr.body='Depends on: #3'
  const other={...s.pr,number:3}
  s.responses['/pulls/3']=()=>other
  assert.equal((await s.scan()).reason,'dependency')
  Object.assign(other,{state:'closed',merged:true,merge_commit_sha:mergeCommit})
  s.onWrite=s.merge
  assert.equal((await s.scan()).status,'merged')
})

test('withdrawal cancels only a matching queue entry and verifies removal',async t=>{
  for (const provider of [gh,gl]) {
    const s=provider(t,true)
    const remote = s.pr??s.mr
    function queued(value) {
      if (s.node) s.node.isInMergeQueue=value
      else s.queued=value
    }
    s.onWrite=()=>queued(true)
    assert.equal((await s.scan()).status,'queued')
    remote.labels=[]
    s.onWrite=()=>queued(false)
    assert.equal((await s.scan()).reason,'cancelled')
    assert.equal((await s.scan()).reason,'cancelled')
    assert.equal(s.writes.length,2)
    if (s.node) {
      assert.ok(s.writes[1].fields.includes('id=pr7'))
      assert.match(s.writes[1].fields[1],/dequeuePullRequest/)
    } else assert.equal(s.writes[1].url,'/merge_requests/7/cancel_auto_merge')
  }
})

test('uncertain cancellation, changed owner and ambiguous submissions never repeat writes',async t=>{
  const s=gh(t,true)
  s.onWrite=()=>{s.node.isInMergeQueue=true}
  await s.scan()
  s.pr.labels=[]
  s.node.mergeQueueEntry.enqueuer.login='someone'
  assert.equal((await s.scan()).reason,'queue-owner')
  assert.equal(s.writes.length,1)
  s.node.mergeQueueEntry.enqueuer.login='service'
  for (let i=0;i<2;i++) assert.equal((await s.scan()).reason,'cancel-unconfirmed')
  assert.equal(s.writes.length,2)
  const direct=gh(t)
  for (const draft of [false,true,false]) {
    direct.pr.draft=draft
    await direct.scan()
  }
  assert.equal(direct.writes.length,1)
})

test('operator and project authority are checked again before writing',async t=>{
  for (const hook of ['beforeSubmit','beforeWrite']) {
    const s=gh(t)
    s.options[hook]=async ()=>false
    assert.equal((await s.scan()).status,'blocked')
    assert.equal(s.writes.length,0)
  }
  const s=gh(t)
  s.events[0].actor.type='Bot'
  assert.equal((await s.scan()).reason,'unauthorized')
  const m=gl(t)
  m.responses['/merge_requests/7/resource_label_events']=()=>[
    {id:1,label,action:'add',user:{username:'ops',bot:true,state:'active'}}]
  assert.equal((await m.scan()).reason,'unauthorized')
})

function unassignedRunner(t) {
  const s=gh(t)
  s.node.commits.nodes[0].commit.statusCheckRollup.state='FAILURE'
  const run={id:71,name:'ci',app:{id:9,slug:'github-actions'},head_sha:head,status:'completed',conclusion:'cancelled'}
  s.job={...run,head_branch:'feature',runner_id:0,runner_name:'',steps:[],run_id:91,run_attempt:1,
    check_run_url:'https://api.github.com/repos/org/repo/check-runs/71'}
  s.workflow={id:91,run_attempt:1,status:'completed',conclusion:'failure',event:'pull_request',
    head_sha:head,head_branch:'feature',head_repository:{full_name:'org/repo'},pull_requests:[{number:7}]}
  s.notes=[{path:'.github',annotation_level:'failure',
    message:'The job was not acquired by Runner of type hosted even after multiple attempts'}]
  Object.assign(s.responses,{
    ['/commits/'+head+'/check-runs']:()=>({total_count:1,check_runs:[run]}),
    '/actions/jobs/71':()=>s.job,'/actions/runs/91':()=>s.workflow,
    '/check-runs/71/annotations':()=>s.notes
  })
  return s
}

test('GitHub retries only an unassigned hosted job once and waits for new checks',async t=>{
  const s=unassignedRunner(t)
  assert.deepEqual(await s.scan(),{number:7,head,base,status:'waiting',reason:'infrastructure',attempt:1})
  assert.equal((await s.scan()).reason,'retry-unconfirmed')
  assert.deepEqual(s.writes,[{method:'POST',url:'/actions/jobs/71/rerun',fields:[]}])
  s.workflow.run_attempt++
  assert.equal((await s.scan()).reason,'ci-unknown')
  assert.equal(s.writes.length,1)
})

test('GitHub only retries a complete batch of verified hosted runner cancellations',async t=>{
  const s=unassignedRunner(t)
  const rules=s.responses['/rules/branches/main']()
  rules[1].parameters.required_status_checks.push({context:'ci2',integration_id:9})
  const second={...s.job,id:72,name:'ci2',check_run_url:'https://api.github.com/repos/org/repo/check-runs/72'}
  const jobs=[s.job,second]
  const other={...s.job,id:73,name:'other',conclusion:'failure'}
  const all={total_count:3,jobs:[...jobs,other]}
  Object.assign(s.responses,{
    '/rules/branches/main':()=>rules,
    ['/commits/'+head+'/check-runs']:()=>({total_count:2,check_runs:jobs}),
    '/actions/jobs/72':()=>second,'/check-runs/72/annotations':()=>s.notes,
    '/actions/runs/91/jobs':()=>all
  })
  assert.equal((await s.scan()).reason,'ci-unknown')
  other.conclusion='success'
  all.total_count=101
  assert.equal((await s.scan()).reason,'ci-unknown')
  all.total_count=3
  second.runner_id=54
  assert.equal((await s.scan()).reason,'ci-unknown')
  second.runner_id=0
  assert.equal((await s.scan()).reason,'infrastructure')
  assert.equal((await s.scan()).reason,'retry-unconfirmed')
  assert.deepEqual(s.writes,[{method:'POST',url:'/actions/runs/91/rerun-failed-jobs',fields:[]}])
})

test('GitHub never replays ordinary cancellations, stale jobs or revoked grants',async t=>{
  for (const change of [
    s=>s.job.steps.push({name:'test'}),s=>s.job.runner_id=33,s=>s.job.head_sha=base,
    s=>s.workflow.event='push',s=>s.workflow.pull_requests=[],s=>s.workflow.head_branch='other',
    s=>s.workflow.status='in_progress',s=>s.notes[0].message='Cancelled by a user',
    s=>s.notes.push({...s.notes[0]}),s=>s.options.beforeSubmit=()=>false,
    s=>s.options.beforeSubmit=()=>{s.pr.labels=[];return true}
  ]) {
    const s=unassignedRunner(t)
    change(s)
    assert.equal((await s.scan()).status,'blocked')
    assert.equal(s.writes.length,0)
  }
  const s=unassignedRunner(t)
  s.onWrite=()=>{throw Error('lost response')}
  for (let i=0;i<2;i++) assert.equal((await s.scan()).reason,'retry-unconfirmed')
  assert.equal(s.writes.length,1)
})

test('only explicit infrastructure job failures are retried once per job and three times per SHA',async t=>{
  const s=gl(t)
  Object.assign(s.mr.head_pipeline,{id:23,status:'failed'})
  const job={id:71,status:'failed',pipeline:{id:23,sha:head},failure_reason:'script_failure'}
  s.responses['/pipelines/23/jobs']=()=>[job]
  assert.equal((await s.scan()).reason,'ci-failed')
  assert.equal(s.writes.length,0)
  job.failure_reason='runner_system_failure'
  s.onWrite=()=>({id:job.id+1})
  for (let i=1;i<=3;i++) {
    assert.equal((await s.scan()).attempt,i)
    assert.equal((await s.scan()).reason,'retry-unconfirmed')
    assert.equal(s.writes.at(-1).url,'/jobs/'+job.id+'/retry')
    job.id++
  }
  assert.equal((await s.scan()).reason,'retry-limit')
  assert.equal(s.writes.length,3)
})

test('a new dependency, stricter policy or issue revocation cancels a queued delivery',async t=>{
  for (const edit of [
    s=>{s.pr.body='Depends on: #3'},s=>{s.config.merge={mode:'manual'}},
    s=>{s.options.beforeSubmit=()=>false}
  ]) {
    const s=gh(t,true)
    s.onWrite=()=>{s.node.isInMergeQueue=true}
    assert.equal((await s.scan()).status,'queued')
    edit(s)
    s.onWrite=()=>{s.node.isInMergeQueue=false}
    assert.equal((await s.scan()).reason,'cancelled')
    assert.equal(s.writes.length,2)
    assert.ok(!fs.readdirSync(s.dir,{recursive:true}).filter(f=>f.endsWith('.json'))
      .some(f=>fs.readFileSync(join(s.dir,f),'utf8').includes('Depends on')))
  }
})

test('a development worker cannot start delivery or even query the platform',async t=>{
  const s=gh(t)
  process.env.FACTORY_WORKER='1'
  await assert.rejects(s.scan(),/worker/)
  assert.deepEqual(s.calls,[])
})

const repairLabel={name:'factory:repair'}
function broken(t) {
  const s=gh(t)
  s.pr.labels.push(repairLabel)
  s.events.push({...s.events[0],id:2,label:repairLabel})
  s.conclusion='failure'
  s.node.commits.nodes[0].commit.statusCheckRollup.state='FAILURE'
  return s
}

test('repair handoff is read-only and pins source, base and both operator grants',async t=>{
  const s=broken(t)
  const ref={number:7,head,base}
  const expected={...ref,sourceBranch:'feature',reason:'ci-failed'}
  assert.deepEqual(await s.scan(),{...expected,status:'blocked',repair:'authorized'})
  assert.deepEqual(await s.verify(ref),expected)
  const evidence=await s.verify(ref,{includeGrants:true})
  assert.deepEqual(evidence,{...expected,grant:1,repair:2})
  for (const change of [{head:base},{base:head},{sourceBranch:'other'},{reason:'conflict'}])
    await assert.rejects(s.verify({...evidence,...change}),/stale/)
  s.events.push({...s.events[1],id:3,event:'unlabeled'})
  await assert.rejects(s.verify(ref),/repair-authorization/)
  s.events.push({...s.events[1],id:4})
  await assert.rejects(s.verify(evidence),/stale/)
  s.events.push({...s.events[1],id:5,actor:{type:'User',login:'not-allowed'}})
  await assert.rejects(s.verify(ref),/repair-authorization/)
  assert.deepEqual(s.writes,[])
})

test('repair cannot target a fork, protected branch, default branch, moved tip or repaired CI',async t=>{
  for (const change of [
    s=>{s.pr.head.repo.full_name='other/repo'},
    s=>{s.responses['/branches/feature']=()=>({name:'feature',protected:true,commit:{sha:head}})},
    s=>{s.responses['']=()=>({full_name:'org/repo',default_branch:'feature'})},
    s=>{s.responses['/branches/feature']=()=>({name:'feature',protected:false,commit:{sha:base}})},
    s=>{s.responses['/branches/main']=()=>({name:'main',protected:true,commit:{sha:head}})},
    s=>{s.node.commits.nodes[0].commit.statusCheckRollup.state='SUCCESS'},
    s=>{s.pr.labels=[repairLabel]},s=>{s.pr.draft=true},
    s=>{s.options.beforeSubmit=()=>false}
  ]) {
    const s=broken(t)
    change(s)
    await assert.rejects(s.verify({number:7,head,base}),String(change))
    assert.deepEqual(s.writes,[])
  }
})

test('GitLab conflict is independently repairable, including when no pipeline ran',async t=>{
  const s=gl(t)
  s.mr.labels.push(repairLabel.name)
  s.mr.has_conflicts=true
  s.mr.head_pipeline=null
  const path='/merge_requests/7/resource_label_events'
  const events=s.responses[path]()
  events.push({...events[0],id:2,label:repairLabel})
  s.responses[path]=()=>events
  const row=await s.scan()
  assert.equal(row.repair,'authorized')
  assert.deepEqual(await s.verify(row),{number:7,head,base,sourceBranch:'feature',reason:'conflict'})
  s.mr.source_project_id=2
  await assert.rejects(s.verify(row),/identity/)
  assert.deepEqual(s.writes,[])
})

test('association guard receives source branch for both merge and repair',async t=>{
  for (const setup of [gh,broken]) {
    const s=setup(t)
    let input
    s.options.beforeSubmit=ref=>{input=ref; return false}
    assert.equal((await s.scan()).reason,'authorization')
    assert.equal(input.sourceBranch,'feature')
    assert.equal(s.writes.length,0)
  }
})

test('ambiguous CI evidence and out-of-order label history cannot authorize repairs',async t=>{
  const s=broken(t)
  s.conclusion='success'
  assert.equal((await s.scan()).repair,'suggested')
  await assert.rejects(s.verify({number:7,head,base}),/repair-authorization/)
  s.conclusion='failure'
  s.events[1].created_at='2026-05-02T00:00:00Z'
  s.events.push({...s.events[1],id:3,created_at:'2026-05-01T00:00:00Z'})
  s.events[1].event='unlabeled'
  assert.equal((await s.scan()).repair,'suggested')
  assert.deepEqual(s.writes,[])
})

const trackedPR = {number:7,head,sourceBranch:'feature'}

test('manual GitHub and GitLab merges are reconciled from owned receipts without a submission',async t=>{
  for (const platform of [gh,gl]) {
    const s=platform(t)
    const remote=s.pr??s.mr
    remote.labels=[]
    s.options.tracked=[trackedPR]
    assert.equal(await s.scan(),undefined)
    s.merge()
    const expected={number:7,head,status:'merged',mergeCommit}
    assert.deepEqual(await s.scan(),expected)
    assert.deepEqual(await s.scan(),expected)
    assert.deepEqual(s.writes,[])
    assert.deepEqual(fs.readdirSync(s.dir,{recursive:true}).filter(name=>name.endsWith('.json')),[])
  }
})

test('manual merge reconciliation rejects closed, retargeted and mismatched receipts',async t=>{
  for (const change of [
    s=>{s.pr.merged=false},
    s=>{s.pr.base.ref='release'},
    s=>{s.pr.head.repo.full_name='fork/repo'},
    s=>{s.pr.head.ref='unrelated'},
    s=>{s.pr.head.sha=base},
    s=>{s.pr.merge_commit_sha=null}
  ]) {
    const s=gh(t)
    s.options.tracked=[trackedPR]
    s.merge()
    change(s)
    s.responses['/pulls']=()=>[]
    assert.equal((await s.scan()).status,'blocked')
    assert.deepEqual(s.writes,[])
  }
})

test('native queue reconciliation distinguishes initial submission from a moving base',async t=>{
  const s=gh(t,true)
  const flags=[]
  let local=base
  s.options.beforeSubmit=ref=>{
    flags.push(ref.queued===true)
    return ref.queued===true || ref.base===local
  }
  s.onWrite=()=>{s.node.isInMergeQueue=true}
  assert.equal((await s.scan()).status,'queued')
  local=s.pr.base.sha=s.node.baseRefOid='d'.repeat(40)
  assert.equal((await s.scan()).status,'queued')
  assert.deepEqual(flags,[false,false,true,true])
  assert.equal(s.writes.length,1)
})

test('authorization lost during repeated platform reads prevents both merge and CI retry',async t=>{
  for (const platform of [gh,gl]) {
    const s=platform(t)
    if (s.mr) {
      Object.assign(s.mr.head_pipeline,{id:23,status:'failed'})
      s.responses['/pipelines/23/jobs']=()=>[{id:71,status:'failed',pipeline:{id:23,sha:head},
        failure_reason:'runner_system_failure'}]
    }
    let grant=true,checks=0
    const path=s.mr?'/merge_requests/7':'/pulls/7'
    const read=s.responses[path]
    s.responses[path]=()=>{
      if (checks) grant=false
      return read()
    }
    s.options.beforeSubmit=()=>{checks++;return grant}
    assert.equal((await s.scan()).reason,'authorization')
    assert.equal(checks,2)
    assert.deepEqual(s.writes,[])
  }
})

test('owner exception needs an explicit current review from an active owner and cannot replace native reviews',async t=>{
  const s=gh(t)
  s.config.merge={mode:'manual'}
  s.pr.user={type:'User',login:'ops'}
  s.pr.base.repo.owner={type:'Organization',login:'org'}
  const review={state:'COMMENTED',user:s.pr.user,body:'factory:owner-approve '+head,commit_id:head}
  const member={state:'active',role:'member',user:s.pr.user,organization:{login:'org'}}
  s.responses['/pulls/7/reviews']=()=>[review]
  s.responses['orgs/org/memberships/ops']=()=>member
  assert.equal((await s.scan()).status,'needs-human')
  s.config.pipelines.delivery.ownerSelfReview=true
  assert.equal((await s.scan()).status,'needs-human')
  member.role='admin'
  review.commit_id=base
  assert.equal((await s.scan()).status,'needs-human')
  review.commit_id=head
  review.body='LGTM'
  assert.equal((await s.scan()).status,'needs-human')
  review.body='factory:owner-approve '+head
  s.count=1
  assert.equal((await s.scan()).reason,'native-approval')
  s.count=0
  assert.equal(s.writes.length,0)
  s.onWrite=()=>{s.merge()}
  assert.equal((await s.scan()).status,'merged')
  assert.equal(s.writes.length,1)
})

test('repair binds the protected live base even when the PR reports its original base',async t=>{
  const {deliveryAdapter}=await import('../src/adapters/delivery.mjs')
  const s=gh(t)
  const repair={name:'factory:repair'}
  s.pr.labels.push(repair)
  s.events.push({...s.events[0],id:2,label:repair})
  s.responses['/branches/main']=()=>({name:'main',protected:true,commit:{sha:mergeCommit}})
  const adapter=deliveryAdapter(s.dir,s.config,s.exec)
  const ref={number:7,sourceBranch:'feature',head,base:mergeCommit}
  assert.deepEqual(await adapter.reviewRepair(ref),{grant:1,repair:2})
  await assert.rejects(adapter.reviewRepair({...ref,base}))
  assert.equal(s.writes.length,0)
})

test('only a recorded factory proposal with a current owner review can deliver listed protected files',async t=>{
  const s=gh(t)
  const path='src/pull-request.mjs'
  s.config.protectedPaths=[path,'src/adapters/']
  s.pr.user={type:'User',login:'ops'}
  s.pr.base.repo.owner={type:'Organization',login:'org'}
  s.responses['orgs/org/memberships/ops']=()=>({state:'active',role:'admin',user:s.pr.user,organization:{login:'org'}})
  const review={state:'COMMENTED',user:s.pr.user,body:'factory:owner-approve '+head,commit_id:head}
  s.responses['/pulls/7/reviews']=()=>[review]
  const policy={number:7,head:'d'.repeat(40),issue:1,owner:'ops',paths:[path]}
  Object.assign(s.config.pipelines.delivery,{ownerSelfReview:true,reviewEvidence:true,maintenanceProposal:policy})
  s.files[0].filename=path
  assert.equal((await s.scan()).reason,'protected-path')
  s.options.confirmProposal=()=>true
  s.files[0].filename='src/adapters/maintenance.mjs'
  assert.equal((await s.scan()).reason,'protected-path')
  s.files[0].filename=path
  policy.paths.push('src/adapters/*')
  assert.equal((await s.scan()).reason,'protected-path')
  policy.paths.pop()
  policy.number=8
  assert.equal((await s.scan()).reason,'protected-path')
  policy.number=7
  review.commit_id=base
  s.approve()
  assert.equal((await s.scan()).reason,'native-approval')
  assert.equal(s.writes.length,0)
  review.commit_id=head
  s.onWrite=()=>s.merge()
  assert.equal((await s.scan()).status,'merged')
  assert.equal(s.writes.length,1)
})
