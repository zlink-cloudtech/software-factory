import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import * as fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {storage,readTickets,readEvents,saveTicket,projects} from '../src/storage.mjs'
import {administer} from '../src/storage-admin.mjs'
import {enqueue,status} from '../src/engine.mjs'

function fixture(t,legacy=false) {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'factory-storage-')))
  const root = join(dir,'repo'), home = join(dir,'data')
  // Model the operator only in this disposable test process. Worker denial
  // cases explicitly supply their role to the CLI in the same isolated home.
  // Mutate only these keys so the Node process and spawned CLI share the
  // native environment and agree on the location of the test repository.
  const fixtureEnv = {HOME:dir, USERPROFILE:dir, FACTORY_HOME:home,
    GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
    FACTORY_WORKER:undefined, FACTORY_ROLE:undefined, FACTORY_PERMISSION:undefined}
  const before = Object.fromEntries(Object.keys(fixtureEnv).map(k=>[k,process.env[k]]))
  function setEnv(values) {
    for (const [key,value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  setEnv(fixtureEnv)
  t.after(()=>{
    setEnv(before)
    fs.rmSync(dir,{recursive:true,force:true})
  })
  fs.mkdirSync(join(root,'.factory'),{recursive:true})
  execFileSync('git',['init','-q',root])
  const source = join(root,'.factory','state')
  if (legacy) fs.mkdirSync(source)
  const cli = (...args)=>spawnSync(process.execPath,[resolve('bin/factory.mjs'),...args],{cwd:root,encoding:'utf8'})
  return {root,home,source,dir,cli}
}

test('uninitialized status is read only, local override is pinned and explicit CLI flags win',t=>{
  const {root,home,dir,cli} = fixture(t)
  const local = join(root,'.factory/local.json')
  fs.writeFileSync(local,JSON.stringify({storage:{provider:'sqlite',path:'~/local-store'}}))
  assert.equal(storage(root).home,home)
  assert.equal(administer(root,'status').dir,null)
  assert.equal(fs.existsSync(home),false)
  const selected = join(dir,'preferred')
  const r = cli('--state-dir',selected,'storage','migrate')
  assert.equal(r.status,0,r.stderr)
  assert.equal(JSON.parse(r.stdout).home,selected)
  assert.throws(()=>storage(root),/registered location/)
  delete process.env.FACTORY_HOME
  assert.throws(()=>storage(root),/registered location/)
  fs.unlinkSync(local)
  assert.equal(storage(root).home,selected)
  assert.equal(cli('storage','status','--state-dir','relative').status,2)
  assert.equal(cli('retro','--all','--write').status,2)
  assert.equal(cli('metrics','--days','1','--hours','2').status,2)
})

test('migration copies all attempts and pending issue intents, keeps the source, and verifies the backup',t=>{
  const {root,source,home,cli} = fixture(t,true)
  const old = storage(root)
  const item = enqueue(root,{id:'T',title:'private',body:'sensitive'})
  const receipt = JSON.stringify({pending:true,digest:'a'.repeat(64)})
  fs.mkdirSync(join(source,'issues'))
  fs.writeFileSync(join(source,'issues/T.json'),receipt)
  const history = []
  for (const attempt of [1,2,10]) {
    const run = join(source,'runs/T',String(attempt))
    fs.mkdirSync(run,{recursive:true})
    const event = {at:new Date().toISOString(),stage:'check',round:0}
    history.push({...event,attempt})
    fs.writeFileSync(join(run,'events.jsonl'),JSON.stringify(event)+'\n')
    fs.writeFileSync(join(run,'0-check.json'),'{"ok":true}')
  }
  const before = administer(root,'backup')
  assert.equal(fs.existsSync(join(before.backup,'queue/T.json')),true)
  const result = cli('storage','migrate')
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).migrated,true)
  assert.doesNotMatch(result.stdout,/private"|sensitive/)
  const store = storage(root)
  assert.equal(store.provider,'sqlite')
  assert.equal(store.dir,join(home,'projects',store.id))
  assert.deepEqual(status(root),[item])
  assert.deepEqual(readEvents(store,'T'),history)
  assert.throws(()=>saveTicket(old,{...item,id:'OTHER'},true),/migrated/)
  assert.equal(fs.existsSync(join(source,'queue/OTHER.json')),false)
  assert.deepEqual(readTickets(old),[item])
  assert.equal(administer(root,'migrate').migrated,false)
  assert.equal(projects(root).length,1)
  const {backup} = administer(root,'backup')
  const snapshot = {...store,dir:backup}
  enqueue(root,{id:'B',title:'after',dependsOn:['T']})
  assert.deepEqual(readTickets(snapshot),[item])
  assert.deepEqual(readEvents(snapshot,'T'),history)
  for (const dir of [source,backup,store.dir]) {
    assert.equal(fs.readFileSync(join(dir,'issues/T.json'),'utf8'),receipt)
    assert.equal(fs.readFileSync(join(dir,'runs/T/10/0-check.json'),'utf8'),'{"ok":true}')
  }
  for (const file of [join(backup,'state.db'),join(store.dir,'state.db'),join(root,'.git/factory-storage.json')])
    assert.equal(fs.statSync(file).mode & 0o077,0)
  fs.unlinkSync(join(store.dir,'state.db'))
  assert.throws(()=>status(root),/unavailable/)
  assert.throws(()=>enqueue(root,{id:'C',title:'lost'}),/unavailable/)
})

test('a live coordinator, linked evidence or corrupt history aborts the switch without partial registration',t=>{
  const {root,source,dir} = fixture(t,true)
  enqueue(root,{id:'T',title:'T'})
  const lock = join(source,'coordinator.lock')
  fs.symlinkSync(process.pid+'-active',lock)
  for (const action of ['migrate','backup']) assert.throws(()=>administer(root,action),/coordinators/)
  fs.unlinkSync(lock)
  fs.symlinkSync(dir,join(source,'runs'))
  assert.throws(()=>administer(root,'migrate'),/Unsafe/)
  fs.unlinkSync(join(source,'runs'))
  fs.mkdirSync(join(source,'runs/T/1'),{recursive:true})
  const journal = join(source,'runs/T/1/events.jsonl')
  fs.writeFileSync(journal,'{incomplete')
  assert.throws(()=>administer(root,'migrate'),/Invalid legacy event/)
  assert.equal(storage(root).provider,'files')
  assert.equal(status(root).length,1)
  assert.deepEqual(projects(root),[])
  fs.writeFileSync(journal,'')
  assert.equal(administer(root,'migrate').migrated,true)
})

test('storage cannot target the project, use a symlink into it or silently create another queue',t=>{
  const {root,dir,home} = fixture(t)
  fs.symlinkSync(root,join(dir,'alias'))
  for (const target of [root,join(root,'.factory'),join(dir,'alias/state')]) {
    process.env.FACTORY_HOME = target
    assert.throws(()=>storage(root,{create:true}),/outside/)
  }
  process.env.FACTORY_HOME = home
  fs.mkdirSync(home)
  fs.symlinkSync(root,join(home,'projects'))
  assert.throws(()=>storage(root,{create:true}),/real directory/)
  assert.equal(fs.existsSync(join(root,'.git/factory-storage.json')),false)
  fs.renameSync(root,join(dir,'projects'))
  process.env.FACTORY_HOME = dir
  assert.throws(()=>storage(join(dir,'projects'),{create:true}),/outside/)
})

test('only an operator can administer storage and missing history cannot be silently recreated',t=>{
  const {root} = fixture(t,true)
  const env = {...process.env,FACTORY_WORKER:'1'}
  for (const args of [['backup'],['migrate'],['import-room',root]]) {
    const r = spawnSync(process.execPath,[resolve('bin/factory.mjs'),'storage',...args],{cwd:root,encoding:'utf8',env})
    assert.match(r.stderr,/Workers cannot/)
  }
  assert.equal(storage(root).provider,'files')
})

test('linked-only legacy state blocks first write and explicit migration combines distinct queues atomically',t=>{
  const {root,dir,source,cli} = fixture(t)
  const linked = join(dir,'linked checkout')
  execFileSync('git',['-C',root,'-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base'])
  execFileSync('git',['-C',root,'worktree','add','--detach','-q',linked])
  const path = join(linked,'.factory/state')
  function make(base,id) {
    fs.mkdirSync(join(base,'queue'),{recursive:true})
    fs.writeFileSync(join(base,'queue',id+'.json'),JSON.stringify({id,title:id,state:'queued',createdAt:new Date().toISOString(),attempt:0}))
  }
  make(path,'A')
  for (const checkout of [root,linked]) {
    assert.throws(()=>enqueue(checkout,{id:'B',title:'B'}),/Linked worktree/)
    assert.equal(administer(checkout,'status').sources[0].tickets,1)
  }
  assert.equal(cli('storage','migrate').status,1)
  make(source,'A')
  assert.equal(administer(root,'backup').backups.length,2)
  const migrate = ()=>cli('storage','migrate','--include-worktrees')
  assert.match(migrate().stderr,/Conflicting/)
  assert.equal(projects(root).length,0)
  assert.equal(fs.existsSync(join(root,'.git/factory-storage.json')),false)
  fs.unlinkSync(join(source,'queue/A.json'))
  make(source,'B')
  const result = migrate()
  assert.equal(result.status,0,result.stderr)
  for (const checkout of [linked,root]) assert.deepEqual(status(checkout).map(t=>t.id).sort(),['A','B'])
  assert.equal(fs.existsSync(join(path,'queue/A.json')),true)
  assert.equal(projects(root).length,1)
})
