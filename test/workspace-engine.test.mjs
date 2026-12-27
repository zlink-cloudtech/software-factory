import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enqueue, run } from '../src/engine.mjs'
import { specReply } from './worker-fixture.mjs'

const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
const config = {issues:{provider:'none'},baseBranch:'main', check:[process.execPath,'--version']}
const worker = task => {
  const {role,cwd} = task
  if (role === 'build') writeFileSync(join(cwd,'result'),'ok')
  return specReply(task) ?? {text:'evidence',verdict:{review:'PASS',approve:'MERGE'}[role]}
}

function fixture(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(),'factory-provider-')))
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  const root = join(temp,'project')
  mkdirSync(root)
  git(root,'init','-b','main')
  git(root,'config','user.name','Test')
  git(root,'config','user.email','test@example.invalid')
  git(root,'config','core.hooksPath','/dev/null')
  mkdirSync(join(root,'.factory/state'),{recursive:true}) // Legacy file-backed evidence.
  writeFileSync(join(root,'.gitignore'),'.factory/state/\n')
  git(root,'add','.')
  git(root,'commit','--no-gpg-sign','-m','initial')
  enqueue(root,{id:'job',title:'provider integration'})
  const out = join(root,'.factory/state/runs/job/1')
  const log = join(out,'workspaces.jsonl')
  const entries = () => readFileSync(log,'utf8').trim().split('\n').map(line => JSON.parse(line))
  const handles = new Map()
  const requests = []
  const released = []
  const workspaces = {
    async acquire(request) {
      const {purpose, ref} = request
      requests.push(request)
      const branch = 'custom-' + purpose
      const cwd = join(temp,'external-' + purpose)
      git(root,'worktree','add','-b',branch,cwd,ref)
      const receipt = Object.freeze({cwd,branch,provider:'test',worktreeId:purpose})
      handles.set(purpose,receipt)
      return receipt
    },
    async release(receipt) {
      await new Promise(resolve=>setImmediate(resolve))
      assert.strictEqual(receipt,handles.get(receipt.worktreeId))
      git(root,'worktree','remove',receipt.cwd)
      released.push(receipt.worktreeId)
    }
  }
  return {root,temp,out,log,entries,requests,released,handles,workspaces}
}

test('external provider owns all paths and branches, including non-detached validation workspaces', async t => {
  const {root,out,log,entries,requests,released,workspaces} = fixture(t)
  const [item] = await run(root,config,worker,{workspaces})
  assert.equal(item.state,'merged',JSON.stringify(item))
  assert.equal(item.branch,'custom-work')
  assert.deepEqual(requests,[['work',item.base],['inspection-0',item.head],['integration',item.base]]
    .map(([purpose,ref])=>({purpose,ref,out,id:'job',attempt:1})))
  assert.deepEqual(released,['inspection-0','integration','work'])
  assert.equal(entries().filter(e=>e.state==='released').length,3)
  assert.equal(statSync(log).mode & 0o777,0o600)
})

test('rejects root, unrelated cloned repo, incorrect SHA, false branch and dirty leases without releasing',async t=>{
  const { root,temp } = fixture(t)
  const clone = join(temp,'clone')
  git(root,'clone',root,clone)
  const cwd = join(temp,'checkout')
  git(root,'worktree','add','--detach',cwd,'HEAD')
  const candidates = [
    {cwd:root,branch:'main'}, {cwd:clone,branch:'main'}, {cwd,branch:'lied'},
    {cwd,branch:''}, {cwd,branch:''}
  ]
  // The clone is deliberately clean, detached and at the exact same SHA.
  git(clone,'switch','--detach')
  candidates[1].branch = ''
  let calls = 0
  for (let i=0; i<candidates.length; i++) {
    if (i) enqueue(root,{id:'job'+i,title:'invalid'})
    if (i===3) git(cwd,'commit','--allow-empty','--no-gpg-sign','-m','wrong head')
    if (i===4) {
      git(cwd,'switch','--detach','main')
      writeFileSync(join(cwd,'dirty'),'keep')
    }
    const workspaces = {acquire:()=>candidates[i],release:()=>calls++}
    const items = await run(root,config,()=>calls++,{workspaces})
    assert.ok(items.every(item=>item.state==='held'),JSON.stringify(items))
    assert.equal(calls,0)
  }
})

test('reusing the builder workspace for inspection is refused without releasing either lease',async t=>{
  const {root,workspaces,handles,released,entries} = fixture(t)
  const acquire = workspaces.acquire
  workspaces.acquire = request => request.purpose==='work' ? acquire(request) : handles.get('work')
  const [item] = await run(root,config,worker,{workspaces})
  assert.equal(item.state,'held')
  assert.deepEqual(released,[])
  assert.deepEqual(entries().map(e=>e.state),['acquired','rejected','retained'])
  assert.ok(existsSync(handles.get('work').cwd))
})

test('release failure stays in private recovery evidence and does not replay a successful merge',async t=>{
  const {root,out,entries,workspaces} = fixture(t)
  const release = workspaces.release
  workspaces.release = receipt => {
    if (receipt.worktreeId==='work') throw Error('private cleanup error')
    return release(receipt)
  }
  const [item] = await run(root,config,worker,{workspaces})
  assert.equal(item.state,'merged')
  const record = entries().at(-1)
  assert.equal(record.state,'release-failed')
  assert.equal(record.error,'private cleanup error')
  assert.equal(record.branch,'custom-work')
  assert.ok(existsSync(record.cwd))
  assert.doesNotMatch(JSON.stringify(item)+readFileSync(join(out,'events.jsonl'),'utf8'), /external-work|private cleanup error/)
})
