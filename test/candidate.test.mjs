import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {acceptCandidate,packageCandidate} from '../src/candidate.mjs'

const id = 'feature.1'
function git(cwd,args,input) {
  return execFileSync('git',args,{cwd,input,env:{PATH:process.env.PATH,HOME:cwd,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Tester',GIT_AUTHOR_EMAIL:'test@example.invalid',
    GIT_COMMITTER_NAME:'Tester',GIT_COMMITTER_EMAIL:'test@example.invalid'},
  stdio:['pipe','pipe','pipe']})
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'factory-transfer-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'receiver'), worker = join(dir,'sender')
  mkdirSync(root)
  git(root,['init','-b','main'])
  writeFileSync(join(root,'file'),'start\n')
  git(root,['add','file'])
  git(root,['commit','-m','base'])
  const base = git(root,['rev-parse','HEAD']).toString().trim()
  git(dir,['clone','--no-local',root,worker])
  function commit(message='factory('+id+'): build') {
    git(worker,['add','-A'])
    git(worker,['commit','-m',message])
    const head = git(worker,['rev-parse','HEAD']).toString().trim()
    return {id,base,head}
  }
  function pack(message) {
    writeFileSync(join(worker,'file'),'new line\n')
    return packageCandidate(worker,commit(message))
  }
  // A hostile sender need not use packageCandidate. Exercise the receiving
  // gate with internally consistent Git objects and disallowed paths.
  function untrusted() {
    const {head} = commit()
    return {base,head,tree:git(worker,['rev-parse','HEAD^{tree}']).toString().trim(),
      commit:git(worker,['cat-file','commit',head]).toString('base64'),
      patch:git(worker,['diff','--binary','--no-renames',base,head]).toString('base64')}
  }
  return {root,worker,base,pack,commit,untrusted}
}
function snapshot(root) {
  return {index:readFileSync(join(root,'.git/index')),file:readFileSync(join(root,'file')),
    refs:git(root,['show-ref','--head']),untracked:readFileSync(join(root,'private'))}
}

test('transfer binary and textual changes across repositories without disturbing index, files, refs or hooks',t=>{
  const {root,worker,base,pack} = fixture(t)
  const binary = Buffer.from([0,255,1,0,2])
  writeFileSync(join(worker,'中文 文件'),binary)
  writeFileSync(join(worker,'script'),'#!/bin/sh\nexit 42\n',{mode:0o755})
  const candidate = pack('factory('+id+'): repair 2')
  assert.throws(()=>git(root,['cat-file','-e',candidate.head]))
  writeFileSync(join(root,'file'),'staged\n')
  git(root,['add','file'])
  writeFileSync(join(root,'file'),'unstaged\n')
  writeFileSync(join(root,'private'),'not tracked')
  const hook = join(root,'.git/hooks/post-index-change')
  writeFileSync(hook,'#!/bin/sh\necho invoked > unexpected\n')
  chmodSync(hook,0o755)
  const before = snapshot(root)
  const payload = JSON.parse(JSON.stringify({...candidate,id,check:true,review:true}))
  assert.deepEqual(acceptCandidate(root,payload,{id,base}),{base,head:candidate.head})
  assert.deepEqual(snapshot(root),before)
  assert.equal(existsSync(join(root,'unexpected')),false)
  assert.equal(existsSync(join(root,'script')),false)
  assert.deepEqual(git(root,['cat-file','commit',candidate.head]),git(worker,['cat-file','commit',candidate.head]))
  assert.deepEqual(git(root,['show',candidate.head+':中文 文件']),binary)
  assert.equal(acceptCandidate(root,payload,{id,base}).head,candidate.head)
})

test('reject mismatched identity, base, patch, tree, commit bytes and oversized payload',t=>{
  const {root,worker,base,pack} = fixture(t)
  const candidate = pack()
  const raw = Buffer.from(candidate.commit,'base64')
  for (const override of [{id:'other'},{base:'a'.repeat(40)},{head:'b'.repeat(40)},{tree:'c'.repeat(40)},
    {patch:Buffer.from('secret').toString('base64')},{commit:raw.subarray(1).toString('base64')},
    {commit:candidate.commit+'\n'},{extra:'a'.repeat(1024*1024)}])
    assert.throws(()=>acceptCandidate(root,{...candidate,...override},{id,base}),/^Error: Development candidate verification failed$/)
  assert.throws(()=>acceptCandidate(root,candidate,{id:'other',base}))
  assert.throws(()=>acceptCandidate(root,candidate,{id,base,protectedPaths:['FILE']}))
  assert.throws(()=>packageCandidate(worker,{...candidate,id,tree:base}))
  for (const altered of [raw.toString().replace('parent '+base,'parent '+base+'\nparent '+base),
    raw.toString().replace('): build','): repair 0'),raw.toString()+'other\n']) {
    const head = git(worker,['hash-object','-t','commit','--stdin'],altered).toString().trim()
    const commit = Buffer.from(altered).toString('base64')
    assert.throws(()=>acceptCandidate(root,{...candidate,head,commit},{id,base}))
  }
})

test('forged valid Git objects cannot bypass path and mode gates',t=>{
  for (const edit of [
    dir=>writeFileSync(join(dir,'.gitmodules'),'no'),
    dir=>{mkdirSync(join(dir,'.factory'));writeFileSync(join(dir,'.factory','rules'),'no')},
    dir=>rmSync(join(dir,'file')),
    dir=>symlinkSync('../target',join(dir,'link')),
    dir=>writeFileSync(join(dir,'bad\npath'),'no')
  ]) {
    const {root,worker,base,untrusted} = fixture(t)
    edit(worker)
    const payload = untrusted()
    assert.throws(()=>acceptCandidate(root,payload,{id,base}),/verification failed/)
    assert.throws(()=>packageCandidate(worker,{...payload,id}),/Cannot package/)
    assert.equal(git(root,['rev-parse','HEAD']).toString().trim(),base)
  }
})

test('sender rejects extra commits or unfamiliar messages',t=>{
  const {worker,commit,base} = fixture(t)
  writeFileSync(join(worker,'file'),'one')
  assert.throws(()=>packageCandidate(worker,commit('other')))
  writeFileSync(join(worker,'file'),'two')
  assert.throws(()=>packageCandidate(worker,{...commit(),base}))
})
