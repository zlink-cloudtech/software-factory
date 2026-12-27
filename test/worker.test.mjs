import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {serveWorkers,runWorker} from '../src/worker.mjs'
import {scheduler} from '../src/scheduler.mjs'

const token = 'unused-local-test-credential'
const member = {id:'one',token,teams:[{name:'core',agent:'codex',capabilities:['node'],capacity:1}]}
const job = {key:'issue',title:'demo',body:'private text',ready:true,revision:'a',generation:'1',priority:0}

async function fixture(t,options={},queueOptions={}) {
  const dir = mkdtempSync(join(tmpdir(),'factory-http-'))
  const q = scheduler({dir},queueOptions)
  const server = await serveWorkers(q,{workers:[member],waitMs:0,...options})
  t.after(()=>{
    server.close()
    server.closeAllConnections()
    rmSync(dir,{recursive:true,force:true})
  })
  const url = 'http://127.0.0.1:'+server.address().port
  const run = (execute,settings={})=>runWorker({id:member.id,url,token,once:true,execute,...settings})
  return {dir,q,run,url}
}

test('authenticated outbound long poll obtains exactly one fixed team and submits only a candidate',async t=>{
  let checks = 0
  const {dir,q,run} = await fixture(t,{waitMs:2000,beforeClaim:async lease=>{
    assert.equal(lease.issue.key,'issue')
    checks++
  }})
  const pending = run(async (lease,signal)=>{
    assert.equal(signal.aborted,false)
    assert.deepEqual(lease.team,member.teams[0])
    assert.equal(checks,1)
    assert.equal(lease.issue.body,job.body)
    return {head:'demo',state:'done'}
  })
  await sleep(50)
  q.upsert(job)
  assert.deepEqual(await pending,{key:job.key,state:'candidate'})
  assert.equal(q.list()[0].state,'candidate')
  assert.equal(readFileSync(join(dir,'control.db')).includes(token),false)
})

test('rejects non-TLS remote service, credential reuse, impersonation and untrusted commands',async t=>{
  const {run,q,url} = await fixture(t)
  await assert.rejects(serveWorkers(q,{workers:[member],host:'0.0.0.0'}),/TLS/)
  await assert.rejects(serveWorkers(q,{workers:[member,{...member,id:'two'}]}),/duplicate/)
  await assert.rejects(run(()=>{}, {url:'http://192.0.2.1/'}),/TLS/)
  await assert.rejects(run(()=>{}, {token:token+'bad'}),/authentication/)
  await assert.rejects(run(()=>{}, {id:'two'}),/authentication/)
  assert.deepEqual(q.workers(),[])
  const headers = {authorization:'Bearer '+token,'x-factory-worker':'one'}
  const response = await fetch(url+'/reconcile',{method:'POST',headers,body:'{}'})
  assert.equal(response.status,404)
  assert.equal(await response.text(),'null')
  assert.equal(await run(()=>assert.fail('no work')),null)
})

test('admission failure quarantines before delivery without leaking details',async t=>{
  const {q,run} = await fixture(t,{beforeClaim:async()=>{throw Error(token)}})
  q.upsert(job)
  await assert.rejects(run(()=>assert.fail('unexpected work')),/^Error: Worker request failed$/)
  assert.equal(q.list()[0].state,'quarantined')
})

test('heartbeats renew a running lease, revocation aborts the callback and fences completion',async t=>{
  let time = 0
  const {q,run} = await fixture(t,{},{leaseMs:3000,now:()=>time})
  q.upsert(job)
  let aborted = false
  await assert.rejects(run(async (lease,signal)=>{
    time = 2000
    for (let i=0;i<100 && q.list()[0].expiresAt === lease.expiresAt;i++) await sleep(15)
    assert.equal(q.list()[0].expiresAt,5000)
    q.upsert({...job,ready:false,generation:''})
    await sleep(3000,undefined,{signal}).catch(()=>{})
    aborted = signal.aborted
    return {head:'late'}
  },{heartbeatMs:200}),/lease failed/)
  assert.equal(aborted,true)
  assert.equal(q.list()[0].result,null)
  assert.equal(q.list()[0].state,'quarantined')
})

test('private errors, malformed and oversized candidates stay out of receipts and storage',async t=>{
  const {q,run,dir} = await fixture(t)
  q.upsert(job)
  for (const exec of [()=>{throw Error(token)},()=>({token}),()=>({}),()=>({data:'x'.repeat(1024*1024)})]) {
    await assert.rejects(run(exec),/^Error: Worker execution or lease failed$/)
    const record = q.list()[0]
    assert.equal(record.state,'quarantined')
    assert.equal(record.result,null)
    q.reconcile(job.key,'retry',record.fence)
  }
  assert.equal(readFileSync(join(dir,'control.db')).includes(token),false)
})
