import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {scheduler} from '../src/scheduler.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'factory-scheduler-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let time = 0
  const reopen = ()=>scheduler({dir},{now:()=>time,leaseMs:120})
  return {dir,q:reopen(),reopen,advance:ms=>time+=ms}
}
const job = (key,fields={})=>({key,revision:'rev1',generation:'grant1',title:'demo',body:'',
  priority:2,ready:true,...fields})
const team = (name='core',capacity=1)=>({name,agent:'local',capacity,capabilities:['node']})
const worker = (id='w',teams=[team()])=>({id,teams})
const done = (q,lease)=>{
  const record = q.complete(lease.workerId,lease.token,{head:'test'})
  return q.reconcile(record.issue.key,'done',lease.fence)
}

test('priority, FIFO, explicit routing, capabilities and dependencies survive restart',t=>{
  const {q,reopen,dir} = fixture(t)
  q.register(worker())
  for (const jobData of [
    job('dep',{priority:0,dependsOn:['low']}),job('held',{priority:0,generation:null,ready:false}),
    job('missing',{priority:0,dependsOn:['absent']}),job('other',{priority:0,team:'unknown'}),
    job('python',{priority:0,capabilities:['python']}),job('low',{priority:3}),
    job('first'),job('second'),job('first'),job('high',{priority:1}),job('top',{priority:0,capabilities:['node']})
  ]) q.upsert(jobData)
  assert.equal(statSync(join(dir,'control.db')).mode & 0o777,0o600)
  for (const key of ['top','high','first','second']) {
    const lease = reopen().claim('w')
    assert.equal(lease.issue.key,key)
    assert.equal(q.claim('w'),null)
    done(q,lease)
  }
  const lease = q.claim('w')
  const candidate = reopen().complete('w',lease.token,{head:'test'})
  assert.equal(candidate.state,'candidate')
  assert.equal(q.claim('w'),null)
  assert.throws(()=>q.complete('w',lease.token,{head:'other'}),/Stale/)
  q.reconcile('low','done',lease.fence)
  assert.equal(q.claim('w').issue.key,'dep')
})

test('load and last allocation choose among online teams, without overriding restrictions',t=>{
  const {q,advance} = fixture(t)
  q.register(worker('a',[team('red',2)]))
  q.register(worker('b',[team('blue')]))
  for (const key of ['1','2','3','4','5']) q.upsert(job(key))
  assert.equal(q.claim('b'),null)
  const first = q.claim('a')
  assert.equal(q.claim('a'),null)
  const second = q.claim('b')
  const third = q.claim('a')
  assert.equal(q.claim('a'),null)
  done(q,first)
  done(q,second)
  done(q,third)
  const fourth = q.claim('b')
  assert.equal(fourth.issue.key,'4')
  done(q,fourth)
  advance(120)
  assert.equal(q.claim('b').issue.key,'5')
  assert.equal(q.workers().find(w=>w.id === 'a').online,false)
})

test('expiration quarantines until checked, both token and reconciliation fence reject old writes',t=>{
  const {q,advance,reopen} = fixture(t)
  q.register(worker())
  q.upsert(job('1'))
  const first = q.claim('w')
  assert.ok(!JSON.stringify(q.list()).includes(first.token))
  advance(100)
  assert.deepEqual(q.heartbeat('w',first.token),{expiresAt:220})
  advance(100)
  assert.equal(reopen().list()[0].state,'leased')
  advance(20)
  assert.throws(()=>q.heartbeat('w',first.token),/Stale/)
  assert.equal(reopen().list()[0].reason,'expired')
  assert.equal(q.claim('w'),null)
  assert.throws(()=>q.reconcile('1','done',first.fence))
  q.reconcile('1','retry',first.fence)
  const next = reopen().claim('w')
  assert.ok(next.fence > first.fence)
  assert.throws(()=>q.complete('w',first.token,{ok:true}),/Stale/)
  assert.throws(()=>q.complete('other',next.token,{ok:true}),/Stale/)
  q.quarantine('w',next.token)
  assert.throws(()=>q.reconcile('1','retry',first.fence),/Stale/)
  assert.equal(q.reconcile('1','cancel',next.fence).state,'cancelled')
  assert.equal(q.upsert(job('1')).state,'cancelled')
})

test('same grant revision drift invalidates active leases and requires fresh authorization',t=>{
  const {q} = fixture(t)
  q.register(worker())
  q.upsert(job('a'))
  const old = q.claim('w')
  const changed = job('a',{revision:'rev2'})
  const record = q.upsert(changed)
  assert.equal(record.state,'quarantined')
  assert.throws(()=>q.reconcile('a','retry',record.fence),/authorization/)
  assert.throws(()=>q.complete('w',old.token,{ok:true}),/Stale/)
  const next = {...changed,generation:'grant2'}
  const renewed = q.upsert(next)
  assert.equal(renewed.state,'quarantined')
  q.reconcile('a','retry',renewed.fence)
  done(q,q.claim('w'))
  assert.equal(q.upsert(next).state,'done')
  assert.equal(q.upsert(job('a')).issue.generation,'grant2')
  assert.equal(q.claim('w'),null)
  q.upsert(job('b'))
  assert.equal(q.upsert(job('b',{revision:'rev2'})).state,'quarantined')
  assert.equal(q.upsert({...next,key:'b'}).state,'queued')
})

test('concurrent processes cannot acquire duplicate leases, projects are isolated',async t=>{
  const {dir} = fixture(t)
  const q = scheduler({dir})
  q.upsert(job('one'))
  q.register(worker('w',[team('core',8)]))
  const source = new URL('../src/scheduler.mjs',import.meta.url).href
  const script = `import {scheduler} from ${JSON.stringify(source)}
    const q = scheduler({dir:process.argv[1]})
    console.log(q.claim('w')?.state || 'empty')`
  const results = await Promise.all(Array.from({length:5},()=>promisify(execFile)(process.execPath,
    ['--input-type=module','-e',script,dir])))
  assert.equal(results.filter(r=>r.stdout.trim()==='leased').length,1)
  assert.equal(fixture(t).q.upsert(job('one')).state,'queued')
})

test('reject unsafe database paths and invalid capacities or priorities',t=>{
  const {q,dir} = fixture(t)
  assert.throws(()=>q.upsert(job('a',{priority:-1})))
  assert.throws(()=>q.register(worker('a',[team('x',0)])))
  writeFileSync(join(dir,'target'),'')
  symlinkSync('target',join(dir,'control.db'))
  assert.throws(()=>q.list(),/Unsafe/)
})

test('only coordinator can attach a PR, receipt is immutable and closed snapshots preserve completion',t=>{
  const {q,reopen} = fixture(t)
  q.upsert(job('one'))
  q.register(worker())
  const {token,fence} = q.claim('w')
  const pr = {number:3,url:'https://example.invalid/pull/3',head:'sha'}
  assert.throws(()=>q.complete('w',token,{pr}),/Untrusted/)
  assert.throws(()=>q.complete('w',token,{pr:null}),/Untrusted/)
  q.complete('w',token,{head:'sha'})
  assert.throws(()=>q.attach('one',fence-1,pr),/Stale/)
  assert.throws(()=>q.attach('one',fence,{...pr,head:'wrong'}),/mismatch/)
  assert.deepEqual(q.attach('one',fence,pr).result.pr,pr)
  assert.deepEqual(reopen().attach('one',fence,pr).result.pr,pr)
  assert.throws(()=>q.attach('one',fence,{...pr,number:4}),/conflict/)
  assert.throws(()=>q.reconcile('one','retry',fence),/already attached/)
  q.reconcile('one','done',fence)
  const closed = q.upsert(job('one',{ready:false,generation:'',closed:true}))
  assert.equal(closed.state,'done')
  assert.deepEqual(closed.result.pr,pr)
  assert.equal(q.upsert(job('one')).state,'done')
})

test('PR ownership survives cancellation and a fresh generation, and cannot be reassigned',t=>{
  const {q,reopen,dir} = fixture(t)
  const key = 'gh:org/repo#42', head = 'a'.repeat(40)
  const pr = {number:50,head,url:'https://example.invalid/pull/50'}
  q.upsert(job(key))
  q.register(worker())
  const {token,fence} = q.claim('w')
  q.complete('w',token,{head})
  assert.equal(q.ownedPR(50),false)
  q.attach(key,fence,pr)
  assert.equal(q.ownedPR(50),true)
  assert.equal(q.ownedPR(50,'gh:org/repo#'),true)
  assert.equal(q.ownedPR(50,'gh:other/repo#'),false)
  const revoked = q.upsert(job(key,{ready:false,generation:''}))
  q.reconcile(key,'cancel',revoked.fence)
  q.upsert(job(key,{generation:'grant2'}))
  assert.equal(q.list()[0].result,null)
  assert.equal(reopen().ownedPR(50),true)
  const next = q.claim('w')
  q.complete('w',next.token,{head})
  assert.throws(()=>q.attach(key,next.fence,pr),/already owned/)
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(join(dir,'control.db'))
  try {
    assert.throws(()=>db.exec('DELETE FROM pr_history'),/append only/)
    assert.throws(()=>db.exec('UPDATE pr_history SET number=99'),/append only/)
  } finally { db.close() }
})

test('repair advances only the matching candidate PR head, retaining worker evidence and preventing rollback',t=>{
  const {q,reopen} = fixture(t)
  const key='glab:group/repo#5', head='a'.repeat(40), repaired='b'.repeat(40), latest='c'.repeat(40)
  q.register(worker())
  q.upsert(job(key))
  const {token,fence} = q.claim('w')
  q.complete('w',token,{head,check:'original'})
  assert.throws(()=>q.repaired(key,fence,head,repaired),/mismatch/)
  q.attach(key,fence,{number:27,head,url:'https://example.invalid/27'})
  q.markPublished(key,fence)
  assert.throws(()=>q.repaired(key,fence-1,head,repaired),/Stale/)
  assert.throws(()=>q.repaired(key,fence,head,'invalid'),/Invalid/)
  const {result} = q.repaired(key,fence,head,repaired)
  assert.equal(result.head,head)
  assert.equal(result.check,'original')
  assert.equal(result.pr.head,repaired)
  assert.equal(result.pr.published,true)
  assert.throws(()=>reopen().repaired(key,fence,head,latest),/mismatch/)
  assert.throws(()=>q.repaired(key,fence,repaired,head),/Repeated/)
  assert.equal(reopen().repaired(key,fence,repaired,latest).result.pr.head,latest)
  q.reconcile(key,'done',fence)
  assert.throws(()=>q.repaired(key,fence,latest,'d'.repeat(40)),/Stale/)
})

test('opening a v1 database backfills existing PR ownership before replacing any job',t=>{
  const {q,reopen,dir} = fixture(t)
  const key = 'gh:org/repo#42', head = 'a'.repeat(40)
  q.register(worker())
  q.upsert(job(key))
  const {token,fence} = q.claim('w')
  q.complete('w',token,{head})
  q.attach(key,fence,{number:6,head,url:'https://example.invalid/6'})
  q.reconcile(key,'done',fence)
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(join(dir,'control.db'))
  try { db.exec('DROP TABLE pr_history; PRAGMA user_version=1') }
  finally { db.close() }
  reopen().upsert(job(key,{generation:'grant2'}))
  assert.equal(q.ownedPR(6,'gh:org/repo#'),true)
})
