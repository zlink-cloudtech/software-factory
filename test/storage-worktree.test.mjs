import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile, execFileSync, spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {enqueue, run, status} from '../src/engine.mjs'
import {projects, readEvents, storage} from '../src/storage.mjs'
import {specReply} from './worker-fixture.mjs'

const bin = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
const execute = promisify(execFile)
const command = (cwd,...args) => execFileSync(process.execPath,[bin,...args],{cwd,encoding:'utf8'})
const git = (cwd,...args) => execFileSync('git',args,{cwd,stdio:'pipe'})
const config = {baseBranch:'main',issues:{provider:'none'},check:[process.execPath,'-e','process.exit(0)']}

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(),'factory-worktrees-')))
  const original = {HOME:process.env.HOME, FACTORY_HOME:process.env.FACTORY_HOME}
  process.env.HOME = base
  process.env.FACTORY_HOME = join(base,'state')
  t.after(() => {
    for (const [name,value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(base,{recursive:true,force:true})
  })
  function repo(name) {
    const root = join(base,name,'demo')
    mkdirSync(root,{recursive:true})
    git(root,'init','-b','main')
    git(root,'config','user.name','Factory test')
    git(root,'config','user.email','factory@example.invalid')
    git(root,'config','core.hooksPath','/dev/null')
    git(root,'commit','--no-gpg-sign','--allow-empty','-m','seed')
    return root
  }
  const root = repo('one')
  const linked = join(base,'linked')
  const outside = join(base,'outside')
  mkdirSync(outside)
  git(root,'worktree','add','-b','linked',linked)
  return {root,linked,outside,repo}
}

test('first use from a linked worktree shares tickets and retains real attempt evidence after removal', async t => {
  const {root,linked,outside} = fixture(t)
  enqueue(linked,{id:'TASK-1',title:'PRIVATE_TITLE',body:'PRIVATE_BODY'})
  const store = storage(root)
  assert.equal(store.provider,'sqlite')
  assert.equal(storage(linked).dir,store.dir)
  assert.equal(store.name,'demo')
  assert.equal(status(root)[0].state,'queued')
  const [result] = await run(linked,{...config,baseBranch:'linked'},async input => {
    if (input.phase) return specReply(input)
    if (input.role === 'build') writeFileSync(join(input.cwd,'result'),'done')
    return {text:'PRIVATE_REPLY'}
  })
  assert.equal(result.state,'merged',result.error)
  assert.deepEqual(status(root),status(linked))
  for (const path of [linked,root]) assert.equal(existsSync(join(path,'.factory/state')),false)
  git(root,'worktree','remove',linked)
  assert.equal(existsSync(linked),false)
  assert.deepEqual(status(root),[result])
  const events = readEvents(store,result.id).filter(e => e.attempt === 1)
  assert.ok(events.some(e => e.stage === 'build'))
  assert.equal(events.at(-1).stage,'merged')
  const check = join(store.dir,'runs',result.id,'1','0-check.json')
  assert.equal(JSON.parse(readFileSync(check,'utf8')).ok,true)
  const local = JSON.parse(command(root,'metrics'))
  assert.equal(local.current.stages.build.samples,1)
  rmSync(root,{recursive:true})
  const all = JSON.parse(command(outside,'metrics','--all'))
  assert.deepEqual(all.current.stages,local.current.stages)
  const report = command(outside,'retro','--all')
  assert.match(report,/\| `TASK-1` \| 已合并 \| 1 \|/)
  assert.match(report,/\| build \| 1 \| 0 \|/)
  assert.doesNotMatch(report,/PRIVATE_/)
  assert.ok(!report.includes(root) && !report.includes(store.dir) && !report.includes(store.id))
  assert.equal(existsSync(root),false)
})

test('a live coordinator holds one lease across the primary and linked checkouts', async t => {
  const {root,linked} = fixture(t)
  const controller = new AbortController()
  const leader = run(root,config,assert.fail,{watch:true,signal:controller.signal})
  try {
    const lease = join(storage(linked).dir,'coordinator.lock')
    const owner = readlinkSync(lease)
    assert.equal(owner.split('-')[0],String(process.pid))
    await assert.rejects(run(linked,{...config,baseBranch:'linked'},assert.fail),/Another coordinator/)
    assert.equal(readlinkSync(lease),owner)
  } finally {
    controller.abort()
    await leader
  }
  assert.deepEqual(await run(linked,{...config,baseBranch:'linked'},assert.fail),[])
})

test('simultaneous first producers in both checkouts register once and retain every enqueue', async t => {
  const {root,linked,outside} = fixture(t)
  const ids = Array.from({length:8},(_,i) => 'JOB-'+i)
  const outputs = await Promise.allSettled(ids.map((id,i) =>
    execute(process.execPath,[bin,'add',id,'title','body'],{cwd:i%2 ? linked : root})))
  for (const result of outputs) assert.equal(result.status,'fulfilled',result.reason?.message)
  assert.equal(projects(outside).length,1)
  assert.equal(storage(root).id,storage(linked).id)
  for (const dir of [root,linked]) assert.deepEqual(status(dir).map(t => t.id).sort(),ids)
  for (const id of ids) assert.deepEqual(readEvents(storage(root),id).map(e => e.stage),['queued'])
})

test('same-named repositories keep separate tickets and --days pools raw durations across all projects', t => {
  const {root,repo,outside} = fixture(t)
  const other = repo('two')
  const at = hours => new Date(Date.now()-hours*3600000).toISOString()
  for (const [i,path] of [root,other].entries()) {
    enqueue(path,{id:'T-1',title:'PRIVATE_'+i})
    const store = storage(path)
    const dir = join(store.dir,'runs/T-1/1')
    mkdirSync(dir,{recursive:true})
    const row = {stage:'check',ok:!i,durationMs:i ? 900 : 10,at:at(60),usage:{steps:i}}
    const rows = i ? [row] : [...Array(19).fill(row),{...row,at:at(100)},{...row,at:at(150)}]
    writeFileSync(join(dir,'metrics.jsonl'),rows.map(r => JSON.stringify(r)).join('\n'))
  }
  const stores = projects(outside)
  assert.equal(stores.length,2)
  assert.notEqual(storage(root).id,storage(other).id)
  assert.equal(status(root)[0].title,'PRIVATE_0')
  assert.equal(status(other)[0].title,'PRIVATE_1')
  assert.equal(JSON.parse(command(other,'metrics','--days','3')).current.stages.check.p95Ms,900)
  rmSync(other,{recursive:true})
  const defaults = JSON.parse(command(outside,'metrics','--all'))
  assert.deepEqual(defaults.current.stages,{})
  assert.equal(defaults.previous.stages.check.samples,20)
  const report = JSON.parse(command(outside,'metrics','--days','3','--all'))
  assert.equal(report.projects,2)
  assert.equal(report.hours,72)
  const check = report.current.stages.check
  assert.equal(check.samples,20)
  assert.equal(check.failures,1)
  assert.equal(check.durationMs,1090)
  assert.equal(check.p95Ms,10)
  assert.deepEqual(check.usage.steps,{total:1,coverage:20})
  assert.equal(report.previous.stages.check.samples,1)
  const retro = command(outside,'retro','--all')
  for (const store of stores) assert.ok(retro.includes('demo · '+store.id.slice(0,8)))
  assert.equal(retro.split('`T-1`').length-1,2)
  assert.doesNotMatch(retro,/PRIVATE_/)
  for (const args of [['metrics','--days','3','--hours','2'],['metrics','--days','0'],['retro','--all','--write']]) {
    assert.equal(spawnSync(process.execPath,[bin,...args],{cwd:outside}).status,2)
  }
  assert.equal(existsSync(join(outside,'.agents')),false)
})
