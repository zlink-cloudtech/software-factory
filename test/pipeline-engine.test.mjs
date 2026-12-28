import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter,join} from 'node:path'
import {developIssue,enqueue,retry,run,status} from '../src/engine.mjs'
import {readBacklogIssue} from '../src/backlog.mjs'
import {specReply} from './worker-fixture.mjs'

const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const config = {
  baseBranch:'main',workspaceProvider:'git',maxRepairs:0,
  check:[process.execPath,'-e','if (require("node:fs").readFileSync("result","utf8") !== "implemented") process.exit(1)'],
  issues:{provider:'gh'},delivery:{mode:'pull-request'},
  pipelines:{provider:'gh',repository:'org/repo',operators:['tester'],readiness:'manual'}
}
const ticket = {id:'TASK-1',title:'Export summary',body:'Export the filtered data'}
const issue = {key:'gh:org/repo#42',number:42,provider:'gh',generation:'9',revision:'a'.repeat(64),
  ready:true,type:'feat',title:ticket.title,body:'Goal: export data\nScope: CSV\nAcceptance: columns match'}
const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'factory-pipeline-engine-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'project'), receipt = join(dir,'created.json'), log = join(dir,'calls')
  mkdirSync(root)
  git(root,'init','-b','main')
  git(root,'config','user.name','Factory test')
  git(root,'config','user.email','test@example.invalid')
  git(root,'config','commit.gpgsign','false')
  git(root,'config','core.hooksPath','/dev/null')
  git(root,'remote','add','origin','https://github.com/org/repo.git')
  mkdirSync(join(root,'.factory/state'),{recursive:true})
  writeFileSync(join(root,'.gitignore'),'.factory/state/\n')
  git(root,'add','.')
  git(root,'commit','-m','base')
  const base = git(root,'rev-parse','HEAD')
  const previous = process.env.PATH
  process.env.PATH = dir+delimiter+previous
  t.after(()=>{process.env.PATH = previous})
  // Stub the executable, not ensureIssue, so the real publication protocol,
  // stdin handling and durable receipt are all exercised without a network.
  writeFileSync(join(dir,'gh'),`#!/usr/bin/env node
const fs = require('node:fs')
const [api,hostFlag,host,methodFlag,method,path] = process.argv.slice(2)
if (api !== 'api' || host !== 'github.com') process.exit(2)
fs.appendFileSync(${JSON.stringify(log)},method+' '+path+'\\n')
if (method === 'GET' && path === 'repos/org/repo') console.log('{"full_name":"org/repo"}')
else if (method === 'GET' && path.startsWith('repos/org/repo/issues?')) console.log('[]')
else if (method === 'POST' && path === 'repos/org/repo/issues') {
  const item = {number:42,id:101,html_url:'https://github.com/org/repo/issues/42',...JSON.parse(fs.readFileSync(0,'utf8'))}
  fs.writeFileSync(${JSON.stringify(receipt)},JSON.stringify(item),{flag:'wx'})
  console.log(JSON.stringify(item))
} else process.exit(3)
`,{mode:0o700})
  return {root,base,receipt,log,out:id=>join(root,'.factory/state/runs',id,'1')}
}

test('planning publishes once and stops before development, then an admitted lease yields a checked candidate',operator,async t=>{
  const {root,base,receipt,log,out} = fixture(t)
  enqueue(root,ticket)
  const phases = []
  const [plan] = await run(root,config,async input=>{
    phases.push(input.phase ?? input.role)
    return specReply(input)
  })
  assert.equal(plan.state,'planned',plan.error)
  assert.equal(plan.issue.number,42)
  assert.deepEqual(phases,['spec','clarify','spec-check'])
  assert.equal(git(root,'worktree','list','--porcelain').split('worktree ').length,2)
  const calls = readFileSync(log,'utf8')
  assert.equal(calls.split('POST ').length,2)
  const row = {...JSON.parse(readFileSync(receipt)),state:'open',labels:[{name:'factory:ready'}]}
  const admitted = await readBacklogIssue(root,config,42,{exec:(_,args)=>{
    const url = args[5]
    if (url === 'graphql') return JSON.stringify({data:{repository:{issue:{...row,lastEditedAt:null}}}})
    if (url.includes('/events?')) return JSON.stringify([{id:9,event:'labeled',label:row.labels[0],
      actor:{type:'User',login:'tester'},created_at:'2026-01-01T00:00:00Z'}])
    return JSON.stringify(url.includes('?') ? [row] : row)
  }})
  assert.equal(admitted.ready,true,admitted.reason)
  const stages = [], id = 'work-1'
  let work
  const candidate = await developIssue(root,config,async input=>{
    stages.push(input.role)
    assert.notEqual(input.cwd,root)
    assert.equal(input.ticket.body,row.body)
    if (input.role === 'tech') return specReply(input)
    if (input.role === 'build') {
      work = input.cwd
      assert.equal(git(work,'rev-parse','HEAD'),base)
      assert.equal(JSON.parse(input.spec).goal,'让下单人直接提交草稿订单')
      assert.deepEqual(input.context?.task?.acceptance?.map(row=>row.id),['AC1'])
      writeFileSync(join(work,'result'),'implemented')
    }
    if (input.role === 'review') {
      assert.notEqual(input.cwd,work)
      assert.equal(git(input.cwd,'branch','--show-current'),'')
      assert.equal(git(input.cwd,'rev-parse','HEAD'),input.head)
      assert.equal(JSON.parse(input.checks).ok,true)
      assert.equal(JSON.parse(input.checks).head,input.head)
      assert.match(input.diff,/result/)
    }
    return {text:input.role+' evidence'}
  },{id,base,issue:admitted})
  assert.deepEqual(stages,['tech','build','review'])
  assert.equal(candidate.base,base)
  assert.equal(candidate.check,digest(join(out(id),'0-check.json')))
  assert.equal(candidate.review,digest(join(out(id),'0-review.json')))
  assert.equal(git(root,'rev-parse','refs/factory/pr/'+id+'/1/head'),candidate.head)
  assert.equal(git(root,'rev-parse',candidate.head+'^'),base)
  assert.equal(git(root,'show',candidate.head+':result'),'implemented')
  assert.equal(git(root,'rev-parse','main'),base)
  assert.equal(existsSync(join(root,'result')),false)
  assert.equal(git(root,'worktree','list','--porcelain').split('worktree ').length,2)
  await run(root,config,assert.fail)
  assert.equal(status(root).find(item=>item.id===id).state,'candidate')
  assert.equal(readFileSync(log,'utf8'),calls)
})

test('development rejects revoked leases and stale checkouts, retaining failed checks without requeueing',async t=>{
  const {root,base,log,out} = fixture(t)
  const invoke = async input=>{
    if (input.role === 'build') writeFileSync(join(input.cwd,'result'),'incomplete')
    return specReply(input) ?? {text:'test evidence'}
  }
  await assert.rejects(developIssue(root,config,assert.fail,{issue:{...issue,ready:false},id:'revoked',base}))
  assert.deepEqual(status(root),[])
  await assert.rejects(developIssue(root,config,assert.fail,{issue,id:'stale',base:'b'.repeat(40)}))
  assert.equal(status(root)[0].state,'held')
  assert.match(status(root)[0].error,/base/)
  await assert.rejects(developIssue(root,config,invoke,{issue,base,id:'red'}))
  const failed = status(root).find(item=>item.id==='red')
  assert.equal(failed.state,'held')
  assert.equal(JSON.parse(readFileSync(join(out('red'),'0-check.json'))).ok,false)
  assert.equal(readFileSync(join(out('red'),'work/result'),'utf8'),'incomplete')
  assert.throws(()=>retry(root,'red'))
  await run(root,config,assert.fail)
  assert.equal(git(root,'rev-parse','main'),base)
  assert.equal(existsSync(log),false)
})

test('without pipelines the existing local workflow still builds, reviews and integrates',async t=>{
  const {root,base,log} = fixture(t)
  enqueue(root,ticket)
  const roles = []
  const [item] = await run(root,{baseBranch:'main',issues:{provider:'none'},check:config.check},async input=>{
    roles.push(input.phase ?? input.role)
    if (input.role === 'build') writeFileSync(join(input.cwd,'result'),'implemented')
    return specReply(input) ?? {text:input.role+' evidence'}
  })
  assert.equal(item.state,'merged',item.error)
  assert.deepEqual(roles.slice(-2),['build','review'])
  assert.notEqual(git(root,'rev-parse','main'),base)
  assert.equal(readFileSync(join(root,'result'),'utf8'),'implemented')
  assert.equal(existsSync(log),false)
})

test('group receipt, clarification, independent spec gate and Issue notification share a single ticket',operator,async t=>{
  const {intake,notifyRoom}=await import('../src/adapters/orca-intake.mjs')
  const {randomUUID}=await import('node:crypto')
  const {root,log}=fixture(t)
  const locate=()=>({groupId:'one',botId:'coordinator',sessionId:'group'})
  const send=text=>intake(root,config,{}, {message:randomUUID()},{
    verify:()=>{},locate,receive:(_,id)=>({id,text,createdAt:Date.now()})
  })
  const notifications=[]
  const onPlanning=item=>notifyRoom(root,config,{},item,undefined,{
    locate,post:(_,request)=>notifications.push(request)
  })
  const initial=send('factory CLI需要支持查看版本')
  const [pending]=await run(root,config,async input=>input.phase==='clarify' ?
    {text:JSON.stringify({questions:[{question:'Which version format?'}]})} : specReply(input),{onPlanning})
  assert.equal(pending.state,'needs-clarification',pending.error)
  assert.equal(notifications.length,1)
  assert.ok(!existsSync(log))
  assert.equal(send('查进度 '+initial.id).questions.length,1)
  assert.equal(send(initial.id+' R1 Q1 SemVer').state,'queued')
  const phases=[]
  const [plan]=await run(root,config,async input=>{
    phases.push(input.phase)
    return specReply(input)
  },{onPlanning})
  assert.deepEqual(phases,['clarify','spec-check'])
  assert.equal(plan.state,'planned',plan.error)
  assert.equal(send('查进度 #42').id,initial.id)
  assert.equal(notifications.length,2)
  assert.ok(notifications.every(n=>n.prompt.includes(initial.id) && !n.prompt.includes('SemVer')))
  assert.equal(readFileSync(log,'utf8').split('POST ').length,2)
})
