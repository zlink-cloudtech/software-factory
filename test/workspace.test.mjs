import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { workspaceProvider } from '../src/adapters/workspace.mjs'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim()
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-workspace ')))
  const root = join(dir, 'project & repo')
  const out = join(dir, 'runs')
  for (const path of [root, out]) mkdirSync(path)
  t.after(() => rmSync(dir, { recursive:true, force:true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Workspace test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'commit', '--allow-empty', '-m', 'seed')
  const request = { id:'T1', attempt:1, purpose:'work', ref: git(root, 'rev-parse', 'HEAD'), out }
  return { root, request, dir }
}

test('headless runners use native Git worktrees and never delete branches', async t => {
  const { root, request } = fixture(t)
  const gitProvider = workspaceProvider(root, { runner:'dsh' })
  const work = await gitProvider.acquire(request)
  assert.equal(work.branch, 'factory/T1/1')
  assert.equal(work.provider, 'git')
  assert.equal(git(work.cwd, 'branch', '--show-current'), work.branch)
  await assert.rejects(gitProvider.release({ ...work }), /active workspace/)
  await assert.rejects(workspaceProvider(root).release(work), /active workspace/)
  await gitProvider.release(work)
  assert.equal(existsSync(work.cwd), false)
  assert.equal(git(root, 'rev-parse', work.branch), request.ref)
  await assert.rejects(gitProvider.release(work), /active workspace/)
  for (const purpose of ['inspection-0', 'integration']) {
    const provider = workspaceProvider(root, { runner:'codex' })
    const lease = await provider.acquire({ ...request, purpose })
    assert.equal(lease.branch, '')
    assert.equal(git(lease.cwd, 'branch', '--show-current'), '')
    await provider.release(lease)
  }
})

test('Git refuses existing paths, dirty changes, switched branches, and unmerged commits', async t => {
  const { root, request } = fixture(t)
  const p = workspaceProvider(root, { workspaceProvider:'git', runner:'orca' })
  mkdirSync(join(request.out, 'work'))
  await assert.rejects(p.acquire(request), /already existed/)
  for (const [index, change] of [
    cwd => writeFileSync(join(cwd, 'untracked'), 'preserve'),
    cwd => git(cwd, 'checkout', '-b', 'other'),
    cwd => git(cwd, 'commit', '--allow-empty', '-m', 'unmerged')
  ].entries()) {
    const lease = await p.acquire({ ...request, purpose:'inspection-' + index })
    change(lease.cwd)
    await assert.rejects(p.release(lease))
    assert.ok(existsSync(lease.cwd))
  }
  assert.throws(() => workspaceProvider(root, { workspaceProvider:'unknown' }), /workspaceProvider/)
  await assert.rejects(p.acquire({ ...request, purpose:'../escape' }), /Invalid/)
})

// The fake Orca executable delegates to Git to issue real worktree receipts.
// PATH contains only this fixture and the local git binary.
function mockOrca(t) {
  const f = fixture(t)
  const original = process.env.PATH
  const bin = join(f.dir, 'bin')
  mkdirSync(bin)
  symlinkSync(original.split(':').map(path => join(path,'git')).find(existsSync), join(bin, 'git'))
  writeFileSync(join(bin, 'orca'), '#!' + process.execPath + '\n' + String.raw`
    const fs = require('node:fs')
    const path = require('node:path')
    const args = process.argv.slice(2)
    const arg = key => args[args.indexOf(key)+1]
    const git = (...a) => require('node:child_process').execFileSync('git', a, {stdio:'ignore'})
    const log = path.join(__dirname, 'calls')
    fs.appendFileSync(log, JSON.stringify(args) + '\n')
    const reply = result => console.log(JSON.stringify({ok:true,result}))
    if (fs.existsSync(path.join(__dirname, 'fail'))) process.exit(7)
    if (args[1] === 'create') {
      const name = arg('--name'), ref = arg('--base-branch')
      const cwd = path.join(__dirname, '..', name)
      const branch = 'local/' + name
      git('worktree','add','-b',branch,cwd,ref)
      reply({worktree:{path:cwd,id:'project::'+cwd,repoId:'project',branch:'refs/heads/'+branch}})
    } else if (args[1] === 'rm') {
      git('worktree','remove',arg('--worktree').split('::')[1])
      reply({removed:true})
    } else process.exit(8)
  `, {mode:0o755})
  process.env.PATH = bin
  t.after(() => { process.env.PATH = original })
  return { ...f, bin, calls: () => readFileSync(join(bin,'calls'),'utf8').trim().split('\n').map(row => JSON.parse(row)) }
}

test('Orca uses exact SHA, actual branch and native worktree ID without forcing or deleting', async t => {
  const {root, request, calls} = mockOrca(t)
  const p = workspaceProvider(root, { runner:'orca' })
  const lease = await p.acquire(request)
  assert.match(lease.branch, /^local\/factory-work-/)
  assert.equal(lease.provider, 'orca')
  const name = lease.branch.slice('local/'.length)
  const env = process.env.ORCA_ENVIRONMENT || process.env.ORCA_PAIRING_CODE ? ['--environment','local'] : []
  await p.release(lease)
  assert.deepEqual(calls(), [
    ['worktree','create','--repo','path:'+root,'--name',name,'--base-branch',request.ref,
      '--setup','skip','--no-parent',...env,'--json'],
    ['worktree','rm','--worktree','id:project::'+lease.cwd,...env,'--json']
  ])
  assert.equal(git(root,'rev-parse',lease.branch),request.ref)
  assert.equal(existsSync(lease.cwd),false)
})

test('Orca preserves dirty allocations and never retries or falls back to another provider', async t => {
  const {root, request, calls, bin} = mockOrca(t)
  const p = workspaceProvider(root, { workspaceProvider:'orca', runner:'codex' })
  const lease = await p.acquire({ ...request, purpose:'integration' })
  writeFileSync(join(lease.cwd,'keep'), 'user change')
  await assert.rejects(p.release(lease), /Dirty/)
  writeFileSync(join(bin,'fail'), '1')
  await assert.rejects(p.acquire(request), /orca worktree create failed/)
  assert.deepEqual(calls().map(row=>row[1]), ['create','create'])
  assert.ok(existsSync(join(lease.cwd,'keep')))
  assert.ok(!existsSync(join(request.out,'work')))
})
