import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {lstatSync,mkdtempSync,readlinkSync,realpathSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {run} from '../src/engine.mjs'
import {control} from '../src/pipelines.mjs'
import {storage} from '../src/storage.mjs'
import {administer} from '../src/storage-admin.mjs'

const baseConfig = {baseBranch:'main',issues:{provider:'none'},check:[process.execPath,'--version']}
const pipelineConfig = {...baseConfig,issues:{provider:'gh'},delivery:{mode:'pull-request'},
  pipelines:{provider:'gh',repository:'example/factory',operators:['operator'],readiness:'manual'}}
const exists = path => !!lstatSync(path,{throwIfNoEntry:false})

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'factory-process-lock-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  execFileSync('git',['init','-q','-b','main',root])
  execFileSync('git',['-C',root,'-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','base'])
  return {root,store:storage(root,{create:true})}
}

function exitedProcess(path) {
  execFileSync(process.execPath,['-e',
    'require("node:fs").symlinkSync(process.pid + "-exited", process.argv[1])',path])
  return readlinkSync(path)
}

const entries = [
  ['queue run','coordinator.lock','dir','.reclaim-',/Another coordinator/,
    ({root})=>run(root,baseConfig,assert.fail)],
  ['pipeline scan','pipeline-scheduler.lock','dir','.reclaim-',/Another coordinator/,
    ({root})=>control(root,pipelineConfig,{scan:async()=>[]}).scanOnce()],
  ['storage backup','factory-admin.lock','common','.',{code:'ESTORAGEBUSY'},
    ({root})=>administer(root,'backup')]
]

for (const [entry,name,directory,separator,busy,operate] of entries) {
  const lockIn = ({store})=>join(store[directory],name)

  test(`${entry} recovers an exited owner and can run twice`,async t=>{
    const repo = fixture(t), lock = lockIn(repo)
    exitedProcess(lock)
    await operate(repo)
    await operate(repo)
    assert.equal(exists(lock),false)
  })

  test(`${entry} recovers when the owner and its reclaimer both exited`,async t=>{
    const repo = fixture(t), lock = lockIn(repo)
    const reclaim = lock+separator+exitedProcess(lock)
    exitedProcess(reclaim)
    await operate(repo)
    await operate(repo)
    assert.equal(exists(lock),false)
    assert.equal(exists(reclaim),false)
  })

  test(`${entry} leaves a living owner in place`,async t=>{
    const repo = fixture(t), lock = lockIn(repo)
    const owner = process.pid+'-live'
    symlinkSync(owner,lock)
    await assert.rejects(async()=>operate(repo),busy)
    assert.equal(readlinkSync(lock),owner)
  })

  test(`${entry} leaves a living reclaimer and its lock in place`,async t=>{
    const repo = fixture(t), lock = lockIn(repo)
    const owner = exitedProcess(lock), reclaim = lock+separator+owner
    const reclaimer = process.pid+'-live'
    symlinkSync(reclaimer,reclaim)
    await assert.rejects(async()=>operate(repo),busy)
    assert.equal(readlinkSync(lock),owner)
    assert.equal(readlinkSync(reclaim),reclaimer)
  })
}

test('storage backup clears a dead legacy reclaimer whose coordinator lock is already gone',t=>{
  const {root,store} = fixture(t)
  const reclaim = join(store.dir,'coordinator.lock.reclaim-2147483647-exited')
  exitedProcess(reclaim)
  const {backup} = administer(root,'backup')
  assert.equal(exists(reclaim),false)
  assert.equal(exists(join(backup,'state.db')),true)
})

test('storage backup still blocks on a live legacy reclaimer without a coordinator lock',t=>{
  const {root,store} = fixture(t)
  const reclaim = join(store.dir,'coordinator.lock.reclaim-2147483647-exited')
  symlinkSync(process.pid+'-live',reclaim)
  assert.throws(()=>administer(root,'backup'),/Stop active coordinators/)
  assert.equal(readlinkSync(reclaim),process.pid+'-live')
})

const lockModule = new URL('../src/process-lock.mjs',import.meta.url).href

for (const point of ['before','after']) {
  test(`a SIGKILL ${point} ownership moves leaves the lock recoverable`,async t=>{
    const {root,store} = fixture(t), lock = join(store.dir,'coordinator.lock')
    const owner = exitedProcess(lock), reclaim = lock+'.reclaim-'+owner
    const result = spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs'
      import {syncBuiltinESMExports} from 'node:module'
      const [file,mutexDir,point,module] = process.argv.slice(1)
      const rename = fs.renameSync
      fs.renameSync = (source,target) => {
        if (target !== file) throw Error('Unexpected rename')
        if (point === 'after') rename(source,target)
        process.kill(process.pid,'SIGKILL')
      }
      syncBuiltinESMExports()
      const {acquireProcessLock} = await import(module)
      acquireProcessLock(file,{mutexDir,busy:Error('busy')})
    `,lock,store.common,point,lockModule],{encoding:'utf8',timeout:10000})
    assert.equal(result.signal,'SIGKILL',result.stderr)
    assert.equal(readlinkSync(lock) === owner,point === 'before')
    assert.equal(exists(reclaim),point === 'before')
    assert.deepEqual(await run(root,baseConfig,assert.fail),[])
    assert.equal(exists(lock),false)
    assert.equal(exists(reclaim),false)
  })
}

test('two processes recovering the same lock produce one owner', {timeout:15000},async t=>{
  const {store} = fixture(t), lock = join(store.dir,'coordinator.lock')
  const reclaim = lock+'.reclaim-'+exitedProcess(lock)
  exitedProcess(reclaim)
  const contenders = Array.from({length:2},()=>{
    const child = spawn(process.execPath,['--input-type=module','-e',`
      const [file,mutexDir,module] = process.argv.slice(1)
      const {acquireProcessLock} = await import(module)
      const busy = Error('busy')
      try {
        const release = acquireProcessLock(file,{mutexDir,busy})
        process.stdout.write('owner\\n')
        process.stdin.once('end',release).resume()
      } catch (error) {
        if (error !== busy) throw error
        process.stdout.write('busy\\n')
      }
    `,lock,store.common,lockModule],{stdio:['pipe','pipe','inherit']})
    t.after(()=>{ if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL') })
    const result = new Promise((resolve,reject)=>{
      child.once('error',reject)
      child.stdout.once('data',chunk=>resolve(String(chunk).trim()))
      child.once('close',(code,signal)=>reject(Error(`Contender exited before reporting (${code ?? signal})`)))
    })
    return {child,result,closed:once(child,'close')}
  })
  const results = await Promise.all(contenders.map(({result})=>result))
  assert.deepEqual([...results].sort(),['busy','owner'])
  const winner = contenders[results.indexOf('owner')].child
  assert.equal(readlinkSync(lock).split('-')[0],String(winner.pid))
  winner.stdin.end()
  assert.deepEqual(await Promise.all(contenders.map(({closed})=>closed)),[[0,null],[0,null]])
  assert.equal(exists(lock),false)
  assert.equal(exists(reclaim),false)
})
