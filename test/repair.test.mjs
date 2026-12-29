import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync,readFileSync,readdirSync} from 'node:fs'
import {repairCandidate,recoverRepair} from '../src/repair.mjs'
import {storage} from '../src/storage.mjs'

const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}
function git(cwd,...args) {
  return execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe',env:{PATH:process.env.PATH,
    GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim()
}
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'factory-repair-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'local'),remote = join(dir,'bare')
  mkdirSync(root)
  git(root,'init','-b','main')
  git(root,'config','user.name','Test worker')
  git(root,'config','user.email','worker@example.invalid')
  git(root,'config','core.hooksPath','/dev/null')
  git(root,'commit','--allow-empty','-m','base')
  const base = git(root,'rev-parse','HEAD')
  const id = 'issue-7-'+'f'.repeat(20)
  git(root,'switch','--detach')
  writeFileSync(join(root,'feature'),'broken')
  git(root,'add','.')
  git(root,'commit','-m','factory('+id+'): build')
  const head = git(root,'rev-parse','HEAD')
  const sourceBranch = 'factory/'+id+'-'+head.slice(0,12)
  git(root,'switch','main')
  git(root,'init','--bare','-b','main',remote)
  git(root,'remote','add','origin',remote)
  git(root,'push','origin','main',head+':refs/heads/'+sourceBranch)
  const config = {baseBranch:'main',delivery:{mode:'pull-request',autoMerge:true},
    pipelines:{provider:'gh',repository:'org/repo',operators:['tester'],readiness:'manual'},
    check:[process.execPath,'-e','if (require("node:fs").readFileSync("feature","utf8") !== "fixed") process.exit(1)']}
  const request = {number:5,head,base,sourceBranch,reason:'ci-failed',repair:'authorized'}
  const store = storage(root,{create:true})
  const f = {root,store,config,request,remote,roles:[],pushes:[],grants:[],guards:0,work:[],reviews:[]}
  const options = {
    // All reads and writes go to the temporary bare repository. Only the
    // canonical name reported to the identity check is synthetic.
    git:(cwd,...args)=>{
      if (args[0]==='remote' && args[1]==='get-url') return 'https://github.com/org/repo.git'
      if (args.includes('push')) {
        f.pushes.push(args)
        assert.ok(!args.some(a=>a.includes('force') || a.startsWith('+')))
        if (f.failBeforePush) throw Error('private transport error')
        const response = git(cwd,...args)
        if (f.lostReceipt) throw Error('private transport error')
        return response
      }
      return git(cwd,...args)
    },
    verify:async(_,config,expected,opts)=>{
      f.grants.push(expected)
      assert.equal(opts.includeGrants,true)
      return {...request,head:expected.head,grant:89,repair:90}
    },
    beforeSubmit:async()=>{ f.guards++; return true },
    invoke:async({role,cwd,head,round,checks})=>{
      f.roles.push(role)
      assert.notEqual(cwd,root)
      assert.equal(git(cwd,'branch','--show-current'),'')
      assert.equal(git(cwd,'rev-parse','HEAD'),head)
      if (role==='repair') {
        f.work.push(cwd)
        writeFileSync(join(cwd,'feature'),f.red && round===1?'still broken':'fixed')
      } else {
        f.reviews.push(cwd)
        assert.ok(!f.work.includes(cwd))
        assert.equal(JSON.parse(checks).ok,true)
        assert.equal(JSON.parse(checks).head,head)
      }
      return {text:'private worker evidence'}
    }
  }
  f.options = options
  f.run = fields=>repairCandidate(root,store,config,{...request,...fields},options)
  f.tip = ()=>git(remote,'rev-parse','refs/heads/'+sourceBranch)
  f.log = ()=>readFileSync(join(store.dir,readdirSync(store.dir).find(name=>name.startsWith('repair-')),'attempt.json'),'utf8')
  return f
}

test('repairs only the original branch by fast-forward, rechecks authority and persists its cap',operator,async t=>{
  const f = fixture(t)
  const first = await f.run()
  assert.equal(first.status,'repaired')
  assert.equal(first.previousHead,f.request.head)
  assert.equal(first.head,f.tip())
  assert.equal(git(f.remote,'rev-parse',first.head+'^'),f.request.head)
  assert.equal(git(f.remote,'show',first.head+':feature'),'fixed')
  assert.equal(git(f.root,'rev-parse','main'),f.request.base)
  assert.equal(git(f.remote,'rev-parse','main'),f.request.base)
  assert.equal(git(f.root,'worktree','list','--porcelain').split('worktree ').length,2)
  assert.deepEqual(f.roles,['repair','review'])
  assert.equal(f.grants.length,2)
  assert.equal(f.grants[1].repair,90)
  assert.equal(f.guards,2)
  assert.deepEqual(await f.run(),first)
  assert.equal(f.pushes.length,1)
  assert.doesNotMatch(f.log(),/private/)
  const invoke = f.options.invoke
  f.options.invoke = async input=>{
    if (input.role==='repair') writeFileSync(join(input.cwd,'more'),'second repair')
    return invoke(input)
  }
  const second = await f.run({head:first.head})
  assert.equal(second.status,'repaired')
  assert.equal(git(f.remote,'rev-parse',second.head+'^'),first.head)
  assert.equal((await f.run({head:second.head})).status,'blocked')
  assert.equal(f.pushes.length,2)
})

test('a failing local check can be repaired once without publishing the red tree',operator,async t=>{
  const f = fixture(t)
  f.red = true
  const result = await f.run()
  assert.equal(result.status,'repaired')
  assert.deepEqual(f.roles,['repair','repair','review'])
  assert.equal(git(f.remote,'rev-parse',result.head+'^'),f.request.head)
  assert.equal(f.pushes.length,1)
  assert.equal((await f.run({head:result.head})).status,'blocked')
})

test('manual forks, stale baseline, conflicts and unauthorized targets are blocked before code runs',operator,async t=>{
  const f = fixture(t)
  for (const fields of [{sourceBranch:'main'},{sourceBranch:'some-feature'},{reason:'conflict'},
    {base:'f'.repeat(40)},{repair:'suggested'},{head:'a'.repeat(40)}])
    assert.equal((await f.run(fields)).status,'blocked')
  f.options.beforeSubmit = async()=>false
  assert.equal((await f.run()).status,'blocked')
  f.options.beforeSubmit = async()=>true
  f.options.verify = async()=>{ throw Error('secret diagnostic') }
  assert.equal((await f.run()).status,'blocked')
  assert.deepEqual(f.roles,[])
  assert.equal(f.tip(),f.request.head)
})

test('withdrawn or replaced grants, protected paths and review edits cannot be published or replayed',operator,async t=>{
  for (const failure of ['grant','issue','protected','review','red']) {
    const f = fixture(t)
    const {verify,invoke} = f.options
    if (failure==='grant') f.options.verify = async(...args)=>{
      const grant = await verify(...args)
      if (f.grants.length>1) grant.repair++
      return grant
    }
    if (failure==='issue') f.options.beforeSubmit = async()=>++f.guards===1
    if (failure==='protected') f.config.protectedPaths = ['private']
    if (failure==='red') f.config.check = [process.execPath,'-e','process.exit(1)']
    f.options.invoke = async input=>{
      const result = await invoke(input)
      if (failure==='review' && input.role==='review' || failure==='protected') writeFileSync(join(input.cwd,'private'),'private')
      return result
    }
    assert.equal((await f.run()).status,'blocked')
    const count = f.roles.length
    assert.ok(count>0)
    assert.equal((await f.run()).status,'blocked')
    assert.equal(f.roles.length,count)
    assert.equal(f.pushes.length,0)
    assert.equal(f.tip(),f.request.head)
    assert.doesNotMatch(f.log(),/private/)
  }
})

test('ambiguous push is reconciled by remote SHA, never blindly retried',operator,async t=>{
  for (const delivered of [true,false]) {
    const f = fixture(t)
    f.lostReceipt = delivered
    f.failBeforePush = !delivered
    assert.equal((await f.run()).status,'uncertain')
    const again = await f.run()
    assert.equal(again.status,delivered?'repaired':'uncertain')
    assert.equal(f.pushes.length,1)
    assert.equal(f.tip()===f.request.head,!delivered)
    assert.deepEqual(f.roles,['repair','review'])
    assert.doesNotMatch(JSON.stringify(again)+f.log(),/private/)
  }
})

test('disallows a changed push destination, moved source ref and late policy revocation',operator,async t=>{
  for (const mode of ['origin','moved','policy']) {
    const f = fixture(t)
    const {git:transport,verify} = f.options
    if (mode==='origin') f.options.git = (cwd,...args)=>args.includes('--push')
      ? 'https://github.com/elsewhere/repo.git' : transport(cwd,...args)
    if (mode==='moved') f.options.verify = async(...args)=>{
      const result = await verify(...args)
      if (f.grants.length===2) git(f.remote,'update-ref','refs/heads/'+f.request.sourceBranch,f.request.base)
      return result
    }
    if (mode==='policy') f.options.beforeWrite = async()=>false
    assert.equal((await f.run()).status,'blocked')
    assert.equal(f.pushes.length,0)
    assert.equal(git(f.remote,'rev-parse','main'),f.request.base)
    if (mode==='origin') assert.deepEqual(f.roles,[])
  }
})

test('read-only recovery requires exact journal, old scheduler head, local pin and live branch',operator,async t=>{
  for (const lostReceipt of [true,false]) {
    const f = fixture(t)
    const {root,store,request,options,config} = f
    const recover = patch=>recoverRepair(root,store,config,{...request,...patch},options)
    const before = readdirSync(store.dir)
    assert.equal(recover(),undefined)
    assert.deepEqual(readdirSync(store.dir),before)
    f.lostReceipt = lostReceipt
    assert.equal((await f.run()).status,lostReceipt?'uncertain':'repaired')
    const log = f.log(), current = f.tip()
    const refs = git(root,'show-ref')
    const expected = {status:'repaired',previousHead:request.head,head:current}
    assert.deepEqual(recover(),expected)
    assert.deepEqual(recover(),expected)
    for (const changed of [{number:request.number+1},{head:current},{base:'b'.repeat(40)},
      {sourceBranch:'main'},{sourceBranch:request.sourceBranch+'-different'}])
      assert.equal(recover(changed),undefined)
    assert.equal(git(root,'show-ref'),refs)
    assert.equal(f.log(),log)
    assert.equal(f.pushes.length,1)
    assert.deepEqual(f.roles,['repair','review'])
    const ref = 'refs/heads/'+request.sourceBranch
    git(f.remote,'update-ref',ref,request.head)
    assert.equal(recover(),undefined)
    assert.equal(f.tip(),request.head)
    git(f.remote,'update-ref',ref,current)
    const pin = git(root,'for-each-ref','--format=%(refname)','refs/factory/repair/')
    git(root,'update-ref','-d',pin,current)
    assert.equal(recover(),undefined)
    assert.equal(f.log(),log)
    assert.equal(f.pushes.length,1)
  }
})

test('review repair integrates current main, independently reviews and pins the updated source',operator,async t=>{
  const {repairReview,baselineMerge}=await import('../src/repair.mjs')
  const f=fixture(t)
  f.config.pipelines.delivery={reviewEvidence:true,reviewRounds:1}
  writeFileSync(join(f.root,'unrelated'),'base change')
  git(f.root,'add','.')
  git(f.root,'commit','-m','new base')
  git(f.root,'push','origin','main')
  const base=git(f.root,'rev-parse','main')
  const request={...f.request,base,issue:issueForReview(),feedback:'AC1 must be fixed'}
  const opts={...f.options,authorize:async()=>({grant:89,repair:90}),invoke:async input=>{
    const r=await f.options.invoke(input)
    return input.role==='review'?{text:JSON.stringify({head:input.head,coverage:[{id:'AC1',status:'verified',evidence:'feature test'}],findings:[]})}:r
  }}
  const result=await repairReview(f.root,f.store,f.config,request,opts)
  assert.equal(result.status,'repaired')
  assert.equal(result.head,f.tip())
  assert.deepEqual(f.roles,['repair','review'])
  assert.equal(git(f.root,'show','-s','--format=%P',result.head),f.request.head+' '+base)
  assert.equal(baselineMerge(f.root,f.request.head,result.head,base),false)
  assert.equal(recoverRepair(f.root,f.store,f.config,request,opts).head,result.head)
  git(f.root,'switch','--detach',f.request.head)
  git(f.root,'merge','--no-edit',base)
  assert.equal(baselineMerge(f.root,f.request.head,git(f.root,'rev-parse','HEAD'),base),true)
})

function issueForReview() {return {title:'test',body:'AC1 ready',type:'feat'}}

test('manual repair refuses a revoked grant or an unresolved defect without updating the PR',operator,async t=>{
  const {repairReview}=await import('../src/repair.mjs')
  const f=fixture(t)
  f.config.pipelines.delivery={reviewEvidence:true,reviewRounds:1}
  const request={...f.request,issue:issueForReview(),feedback:'fix'}
  const opts={...f.options,authorize:async()=>({grant:89})}
  await assert.rejects(repairReview(f.root,f.store,f.config,request,opts))
  assert.equal(f.roles.length,0)
  opts.authorize=async()=>({grant:89,repair:90})
  assert.equal((await repairReview(f.root,f.store,f.config,request,opts)).status,'held')
  assert.equal(f.tip(),request.head)
  assert.equal(f.pushes.length,0)
})

test('review evidence binds the commit, all criteria and every significant finding',async()=>{
  const {reviewProblems}=await import('../src/review-gate.mjs')
  const head='a'.repeat(40)
  const row={head,coverage:['AC1','AC2'].map(id=>({id,status:'verified',evidence:'assertion'})),findings:[]}
  const problems=()=>reviewProblems(JSON.stringify(row),head,'AC1 AC2 AC2')
  assert.deepEqual(problems(),[])
  row.findings.push({severity:'medium',detail:'regression'})
  assert.ok(problems().length)
  row.findings[0].severity='low'
  assert.deepEqual(problems(),[])
  row.coverage.pop()
  assert.ok(problems().length)
  assert.ok(reviewProblems('PASS',head,'').length)
})

test('resuming a checked repair revalidates the PR, integrates main and never publishes old attempts',operator,async t=>{
  const {repairReview}=await import('../src/repair.mjs')
  const f=fixture(t)
  f.config.pipelines.delivery={reviewEvidence:true,reviewRounds:1}
  const request={...f.request,issue:issueForReview(),feedback:'fix'}
  let grant=90
  const opts={...f.options,authorize:async()=>({grant:89,repair:grant})}
  const run=fields=>repairReview(f.root,f.store,f.config,{...request,...fields},opts)
  const {checkpoint,status}=await run()
  assert.equal(status,'held')
  assert.equal(checkpoint,git(f.work[0],'rev-parse','HEAD'))
  writeFileSync(join(f.work[0],'feature'),'uncommitted')
  await assert.rejects(run({resume:f.request.head}))
  const forged=git(f.root,'commit-tree',checkpoint+'^{tree}','-p',request.head,'-m',
    'factory(repair-5-'+request.head.slice(0,12)+'): review repair 2')
  await assert.rejects(run({resume:forged}))
  grant=undefined
  await assert.rejects(run({resume:checkpoint}))
  assert.equal(f.work.length,1)
  assert.equal(f.pushes.length,0)
  grant=91
  writeFileSync(join(f.root,'unrelated'),'keep new base')
  git(f.root,'add','.')
  git(f.root,'commit','-m','new base')
  git(f.root,'push','origin','main')
  const base=git(f.root,'rev-parse','main')
  opts.invoke=async input=>{
    if(input.role==='repair'){
      assert.equal(readFileSync(join(input.cwd,'feature'),'utf8'),'fixed')
      assert.equal(readFileSync(join(input.cwd,'unrelated'),'utf8'),'keep new base')
      writeFileSync(join(input.cwd,'verified'),'another repair')
    }
    const result=await f.options.invoke(input)
    return input.role==='review'?{text:JSON.stringify({head:input.head,coverage:[{id:'AC1',status:'verified',evidence:'fixed'}],findings:[]})}:result
  }
  const done=await run({resume:checkpoint,base})
  assert.equal(done.status,'repaired')
  assert.equal(git(f.root,'show','-s','--format=%P',done.head),request.head+' '+base)
  assert.equal(f.tip(),done.head)
  assert.deepEqual(f.roles,['repair','review','repair','review'])
  assert.equal(f.pushes.length,1)
  assert.equal(readFileSync(join(f.work[0],'feature'),'utf8'),'uncommitted')
})

test('resume a merge repair after main changes without carrying old permissions',operator,async t=>{
  const {repairReview}=await import('../src/repair.mjs')
  const f=fixture(t)
  f.config.pipelines.delivery={reviewEvidence:true,reviewRounds:1}
  function advance(value){
    writeFileSync(join(f.root,'shared'),value+'\n')
    git(f.root,'add','.')
    git(f.root,'commit','-m','new base '+value)
    git(f.root,'push','origin','main')
    return git(f.root,'rev-parse','main')
  }
  const req={...f.request,base:advance('first'),issue:issueForReview(),feedback:'fix'}
  const opts={...f.options,authorize:async()=>({grant:89,repair:90}),invoke:async input=>{
    if(input.role==='repair') writeFileSync(join(input.cwd,'shared'),'candidate\n')
    return f.options.invoke(input)
  }}
  const held=await repairReview(f.root,f.store,f.config,req,opts)
  const next={...req,base:advance('second'),resume:held.checkpoint}
  f.config.protectedPaths=['shared']
  await assert.rejects(repairReview(f.root,f.store,f.config,next,opts),/Protected path/)
  assert.equal(f.work.length,1)
  f.config.protectedPaths=[]
  opts.invoke=async input=>{
    if(input.role==='repair'){
      assert.equal(JSON.parse(input.spec).conflicts,'shared')
      assert.match(readFileSync(join(input.cwd,'shared'),'utf8'),/<<<<<<<[\s\S]*candidate[\s\S]*second/)
      writeFileSync(join(input.cwd,'shared'),'resolved\n')
    }
    return f.options.invoke(input)
  }
  const result=await repairReview(f.root,f.store,f.config,next,opts)
  assert.equal(result.status,'held')
  assert.equal(git(f.root,'show','-s','--format=%P',result.checkpoint),next.head+' '+next.base)
  assert.equal(f.pushes.length,0)
})

test('maintenance binds one checkpoint, issue, source, protected filenames, grants and final receipt',operator,async t=>{
  const {repairReview,confirmProposal}=await import('../src/repair.mjs')
  const f=fixture(t)
  const path='src/pull-request.mjs'
  const proposal={number:5,issue:7,head:f.request.head,paths:[path],owner:'tester'}
  f.config.protectedPaths=['src/']
  f.config.pipelines.delivery={reviewEvidence:true,ownerSelfReview:true,maintenanceProposal:proposal,reviewRounds:1}
  const issue={...issueForReview(),number:7,key:'gh:org/repo#7',revision:'version',generation:'grant'}
  const request={...f.request,issue,feedback:'fix'}
  const opts={...f.options,authorize:async()=>({grant:89,repair:90})}
  const run=fields=>repairReview(f.root,f.store,f.config,{...request,...fields},opts)
  const {checkpoint:resume}=await run()
  const fields={maintenance:true,resume}
  await assert.rejects(run({maintenance:true}))
  await assert.rejects(run({...fields,issue:{...issue,number:8}}))
  proposal.head='d'.repeat(40)
  await assert.rejects(run(fields))
  proposal.head=request.head
  let filename='src/other.mjs'
  opts.invoke=async input=>{
    const result=await f.options.invoke(input)
    if(input.role==='repair'){
      mkdirSync(join(input.cwd,'src'))
      writeFileSync(join(input.cwd,filename),'proposed')
      return result
    }
    return {text:JSON.stringify({head:input.head,coverage:[{id:'AC1',status:'verified',evidence:'verified'}],findings:[]})}
  }
  await assert.rejects(run(fields))
  filename=path
  await assert.rejects(run({resume}),/Protected path/)
  assert.equal(f.pushes.length,0)
  const done=await run(fields)
  assert.equal(done.status,'repaired')
  const item={...f.request,head:done.head,grant:89,repair:90}
  const confirmed=(changes={},source=issue)=>confirmProposal(f.root,f.store,f.config,{...item,...changes},source,opts)
  assert.ok(confirmed())
  assert.equal(confirmed({head:resume}),false)
  assert.equal(confirmed({repair:91}),false)
  assert.equal(confirmed({},{...issue,revision:'changed'}),false)
  proposal.paths.push('src/pipelines.mjs')
  assert.equal(confirmed(),false)
  assert.deepEqual(f.config.protectedPaths,['src/'])
})

test('maintenance accepts handoff descriptions but no prompt, role or permission edits',operator,async t=>{
  const {repairReview}=await import('../src/repair.mjs')
  const f=fixture(t)
  const path='teams/standard.json'
  const team=JSON.parse(readFileSync(new URL('../teams/standard.json',import.meta.url)))
  mkdirSync(join(f.root,'teams'))
  writeFileSync(join(f.root,path),JSON.stringify(team))
  git(f.root,'add','.')
  git(f.root,'commit','-m','add team')
  git(f.root,'push','origin','main')
  const base=git(f.root,'rev-parse','main')
  const proposal={number:5,issue:7,head:f.request.head,paths:[path,'src/worker.mjs'],owner:'tester'}
  f.config.protectedPaths=['teams/','src/worker.mjs']
  f.config.pipelines.delivery={reviewEvidence:true,ownerSelfReview:true,maintenanceProposal:proposal,reviewRounds:1}
  const issue={...issueForReview(),number:7,key:'gh:org/repo#7',revision:'version',generation:'grant'}
  const request={...f.request,base,issue,feedback:'fix'}
  const opts={...f.options,authorize:async()=>({grant:89,repair:90})}
  const {checkpoint:resume}=await repairReview(f.root,f.store,f.config,request,opts)
  async function attempt(change) {
    const next=structuredClone(team)
    change(next)
    const invoke=async input=>{
      if(input.role==='repair') writeFileSync(join(input.cwd,path),JSON.stringify(next))
      return f.options.invoke(input)
    }
    return repairReview(f.root,f.store,f.config,{...request,resume,maintenance:true},{...opts,invoke})
  }
  await assert.rejects(attempt(row=>row.roles.spec.prompt='another prompt'))
  await assert.rejects(attempt(row=>row.roles.approve.description='different'))
  await assert.rejects(attempt(row=>row.roles.tech.permission='write'))
  assert.equal((await attempt(row=>row.roles.tech.description='handoff')).status,'held')
  assert.equal(f.reviews.length,2)
  assert.equal(f.pushes.length,0)
})

test('failed inspections expose only tracked test locations in repair feedback',operator,async t=>{
  const {repairReview}=await import('../src/repair.mjs')
  const f=fixture(t)
  f.config.pipelines.delivery={reviewEvidence:true,reviewRounds:2}
  f.config.check=[process.execPath,'-e',`console.error('test at test/example.test.mjs:2:4')
    console.error('test at test/untracked.test.mjs:5:7')
    console.error('private diagnostic')
    process.exit(1)`]
  const feedback=[]
  const invoke=async input=>{
    feedback.push(input.feedback)
    mkdirSync(join(input.cwd,'test'),{recursive:true})
    writeFileSync(join(input.cwd,'test/example.test.mjs'),String(input.round))
    return f.options.invoke(input)
  }
  const result=await repairReview(f.root,f.store,f.config,{...f.request,issue:issueForReview(),feedback:'fix'},
    {...f.options,invoke,authorize:async()=>({grant:89,repair:90})})
  assert.equal(result.status,'held')
  assert.match(feedback[1],/test\/example.test.mjs:2:4/)
  assert.doesNotMatch(feedback[1],/untracked|private diagnostic/)
  assert.equal(f.pushes.length,0)
})

test('maintenance limits generator proposals to the original specification slots',operator,async t=>{
  const {repairReview}=await import('../src/repair.mjs')
  const {guidanceOnly}=await import('../src/adapters/maintenance.mjs')
  const f=fixture(t)
  const path='src/shared-skills.mjs', target='src/adapters/targets.mjs'
  const guide="export const guide = [\n    '需求拆解按 factory-spec 起草。当前派单规定的 JSON 格式优先。',\n    '其他',\n]\n"
  const updated=guide.replace('起草','起草和校验')
  const cli='    `${cli} add <id> <title> <body> [--type feat|bug|doc|refactor]`,'
  const stages="    '若派单标明需求拆解阶段，按原流程。所有这些阶段只读，禁止修改代码与代答。',"
  assert.ok(guidanceOnly(target,cli,cli.replace('refactor]', 'refactor|research]')))
  assert.ok(guidanceOnly(target,stages,stages.replace('原流程','指定流程')))
  assert.equal(guidanceOnly(target,stages,stages.replace('只读','可写')),false)
  assert.equal(guidanceOnly(target,cli,cli.replace('add','run')),false)
  assert.equal(guidanceOnly(path,guide,updated.replace('优先','可选')),false)
  assert.equal(guidanceOnly(path,guide,updated.replace('起草','起草\n')),false)
  assert.equal(guidanceOnly(path,guide,updated.replace('起草',"'+call()+'")),false)
  mkdirSync(join(f.root,'src'))
  writeFileSync(join(f.root,path),guide)
  git(f.root,'add','.')
  git(f.root,'commit','-m','guide fixture')
  git(f.root,'push','origin','main')
  const base=git(f.root,'rev-parse','main')
  const proposal={number:5,issue:7,head:f.request.head,paths:[path],owner:'tester'}
  f.config.protectedPaths=[path]
  f.config.pipelines.delivery={reviewEvidence:true,ownerSelfReview:true,maintenanceProposal:proposal,reviewRounds:1}
  const issue={...issueForReview(),number:7,key:'gh:org/repo#7',revision:'version',generation:'grant'}
  const request={...f.request,base,issue,feedback:'fix'}
  const opts={...f.options,authorize:async()=>({grant:89,repair:90})}
  const {checkpoint:resume}=await repairReview(f.root,f.store,f.config,request,opts)
  function attempt(content) {
    const invoke=async input=>{
      if(input.role==='repair') writeFileSync(join(input.cwd,path),content)
      return f.options.invoke(input)
    }
    return repairReview(f.root,f.store,f.config,{...request,resume,maintenance:true},{...opts,invoke})
  }
  await assert.rejects(attempt(updated.replace('其他','改写其他指令')))
  await assert.rejects(attempt(updated.replace('export','throw')))
  assert.equal((await attempt(updated)).status,'held')
  assert.equal(f.reviews.length,2)
  assert.equal(f.pushes.length,0)
})
