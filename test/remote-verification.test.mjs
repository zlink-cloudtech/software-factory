import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {verifyRemoteCandidate} from '../src/engine.mjs'
import {storage} from '../src/storage.mjs'

const git = (cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const digest = file=>createHash('sha256').update(readFileSync(file)).digest('hex')

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'factory-verify-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  git(root,'init','-b','main')
  git(root,'config','user.name','Test')
  git(root,'config','user.email','test@example.invalid')
  git(root,'config','core.hooksPath','/dev/null')
  git(root,'config','commit.gpgsign','false')
  writeFileSync(join(root,'.gitignore'),'ignored-cache\n')
  git(root,'add','.')
  git(root,'commit','-m','base')
  const base = git(root,'rev-parse','HEAD')
  git(root,'switch','-c','candidate')
  writeFileSync(join(root,'feature'),'candidate')
  git(root,'add','.')
  git(root,'commit','-m','factory(issue-42): build')
  const head = git(root,'rev-parse','HEAD')
  git(root,'switch','main')
  const issue = {key:'gh:org/repo#42',number:42,base,title:'Export',body:'Create an export',type:'feat',
    ready:true,generation:'9',revision:'a'.repeat(64)}
  const config = {workspaceProvider:'git',baseBranch:'main',pipelines:{provider:'gh',repository:'org/repo'},
    delivery:{mode:'pull-request'},check:[process.execPath,'-e',`
      const fs = require('node:fs')
      if(process.env.FACTORY_WORKER!=='1'||fs.readFileSync('feature','utf8')!=='candidate') process.exit(1)
      fs.writeFileSync('ignored-cache','must not reach reviewer')
      console.log('coordinator check')
    `]}
  const assignment = {id:'issue-42',issue,head,check:'f'.repeat(64),review:'f'.repeat(64)}
  const run = (invoke,options={})=>verifyRemoteCandidate(root,config,invoke,{...assignment,...options})
  return {root,base,head,config,issue,run}
}

test('coordinator derives its own check and review evidence in separate detached native worktrees',async t=>{
  const {root,head,base,issue,run} = setup(t)
  let reviewer
  const proof = await run(async input=>{
    assert.equal(input.role,'review')
    reviewer = input.cwd
    assert.notEqual(reviewer,root)
    assert.equal(git(reviewer,'branch','--show-current'),'')
    assert.equal(git(reviewer,'rev-parse','HEAD'),head)
    assert.equal(existsSync(join(reviewer,'ignored-cache')),false)
    assert.equal(input.head,head)
    assert.equal(input.base,base)
    assert.equal(input.ticket.body,issue.body)
    assert.equal(JSON.parse(input.spec).requirements,issue.body)
    assert.match(input.diff,/feature/)
    const checks = JSON.parse(input.checks)
    assert.equal(checks.head,head)
    assert.equal(checks.ok,true)
    assert.match(checks.output,/coordinator check/)
    input.recordDispatch({ticket:input.ticket.id,role:input.role})
    return {text:'independent review'}
  })
  const parent = join(storage(root).dir,'remote-checks',proof.id)
  const out = join(parent,readdirSync(parent)[0])
  assert.deepEqual(proof,{id:'issue-42',head,base,check:digest(join(out,'check.json')),review:digest(join(out,'review.json'))})
  const workspaces = readFileSync(join(out,'workspaces.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l))
  assert.deepEqual(workspaces.map(r=>r.state),['acquired','released','acquired','released'])
  assert.ok(workspaces.every(w=>w.ref===head))
  assert.notEqual(workspaces[0].cwd,reviewer)
  assert.equal(workspaces[2].cwd,reviewer)
  assert.equal(git(root,'rev-parse','HEAD'),base)
  assert.equal(git(root,'worktree','list','--porcelain').split('worktree ').length,2)
  assert.equal(existsSync(join(root,'feature')),false)
})

test('forged receipts never bypass policy, stale base, revoked readiness or a failing coordinator check',async t=>{
  const {config,run,issue,base} = setup(t)
  await assert.rejects(run(assert.fail,{issue:{...issue,ready:false}}),/lease/)
  await assert.rejects(run(assert.fail,{head:base}),/stale base/)
  config.protectedPaths = ['feature']
  await assert.rejects(run(assert.fail),/Protected/)
  config.protectedPaths = []
  config.check = [process.execPath,'-e','process.exit(9)']
  await assert.rejects(run(assert.fail),/Coordinator check failed/)
  config.check = [process.execPath,'-e','require("node:fs").writeFileSync("feature","tampered")']
  await assert.rejects(run(assert.fail),/Unexpected edits/)
})

test('missing, cancelled and dirty reviewer results cannot authorize publication',async t=>{
  const {run} = setup(t)
  await assert.rejects(run(async()=>({text:'  '})),/Empty coordinator review/)
  const controller = new AbortController()
  await assert.rejects(run(async()=>{
    controller.abort()
    return {text:'late'}
  },{signal:controller.signal}),{name:'AbortError'})
  await assert.rejects(run(async input=>{
    writeFileSync(join(input.cwd,'feature'),'modified')
    return {text:'forged'}
  }),/Unexpected edits/)
})

test('switching to another branch at the same commit invalidates review',async t=>{
  const {run} = setup(t)
  await assert.rejects(run(async input=>{
    git(input.cwd,'switch','candidate')
    return {text:'passed'}
  }),/inspection changed/)
})

test('index flags cannot hide tracked edits from the coordinator',async t=>{
  const {run} = setup(t)
  await assert.rejects(run(async input=>{
    git(input.cwd,'update-index','--assume-unchanged','feature')
    writeFileSync(join(input.cwd,'feature'),'modified')
    return {text:'passed'}
  }),/inspection changed|Unexpected edits/)
})
