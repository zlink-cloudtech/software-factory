import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { activityStats, importActivity, roomActivity, summarizeActivity } from '../src/activity.mjs'

const now = Date.parse('2026-10-02T00:00:00Z')
const ago = hours => new Date(now-hours*3600000).toISOString()
const token = n => 'SF_'+n.toString(16).padStart(32,'0')
const task = {ticket:'PLAN-12',role:'review',attempt:1,round:0}
const row = { ...task,token:token(1),state:'requesting',at:ago(1),sessionId:'PRIVATE_SESSION',
  botId:'PRIVATE_BOT',groupId:'PRIVATE_ROOM',text:'PRIVATE_REPLY',cwd:'/private/path',error:'PRIVATE_ERROR' }

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(),'factory-activity-'))
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}))
  const source = join(dir,'raw')
  fs.mkdirSync(source)
  function write(name,rows) {
    const file = join(source,name)
    fs.writeFileSync(file,rows.map(item => JSON.stringify(item)).join('\n')+'\n')
    return file
  }
  return {store:{dir},source,write,log:join(dir,'activity.jsonl')}
}

test('one dispatch per token, pending posts stay unknown and a later reply supersedes them',t => {
  const {store,source,write,log} = fixture(t)
  assert.deepEqual(roomActivity(store),[])
  const records = [row,{...row,state:'posted',at:ago(0.5)},{...row,token:token(2),state:'requested'}]
  write('room.jsonl',records)
  write('metrics.jsonl',[{stage:'review',ok:true}])
  write('events.jsonl',[{stage:'queued'}])
  write('workspaces.jsonl',[{path:'PRIVATE'}])
  assert.deepEqual(importActivity(store,source),{imported:2,skipped:0})
  assert.deepEqual(roomActivity(store).map(r=>r.state),['unknown','unknown'])
  write('room.jsonl',[...records,{...row,state:'answered',at:ago(0)}])
  assert.deepEqual(importActivity(store,source),{imported:1,skipped:1})
  const saved = fs.readFileSync(log,'utf8')
  assert.doesNotMatch(saved,/PRIVATE|private|SF_|groupId|botId|sessionId|text|token|cwd/)
  assert.equal(fs.statSync(log).mode & 0o777,0o600)
  assert.deepEqual(importActivity(store,source),{imported:0,skipped:2})
  assert.equal(fs.readFileSync(log,'utf8'),saved)
  assert.deepEqual(roomActivity(store),[
    {...task,phase:'review',at:ago(0),state:'answered',durationMs:3600000},
    {...task,phase:'review',at:ago(1),state:'unknown'}
  ])
})

test('native acceptance files without timestamps use mtime but never infer duration or a successful answer',t => {
  const {store,source,write} = fixture(t)
  const native = {...row,at:undefined,phase:'spec-check',durationMs:100,outcome:'PRIVATE_REPLY'}
  const file = write('review.jsonl',[native,{...native,state:'scheduled'}, {...native,state:'posted'}])
  fs.utimesSync(file,now/1000,now/1000)
  const nested = join(source,'older')
  fs.mkdirSync(nested)
  fs.writeFileSync(join(nested,'review.jsonl'),'invalid')
  importActivity(store,source)
  assert.deepEqual(roomActivity(store),[{...task,phase:'spec-check',at:ago(0),state:'unknown'}])
  const stage = activityStats(store,{now}).current.stages['spec-check']
  assert.deepEqual(stage,{samples:1,answered:0,failures:0,unknown:1,timed:0,durationMs:null,p95Ms:null})
})

test('bad evidence, conflicting identities, oversized files and links fail before importing anything',t => {
  const {store,source,write,log} = fixture(t)
  const file = write('a.jsonl',[row])
  function rejected(dir=source) {
    assert.throws(() => importActivity(store,dir),{message:'无效的 Orca 派单记录或目录'})
    assert.equal(fs.existsSync(log),false)
  }
  for (const invalid of [
    {ticket:'../PRIVATE'},{ticket:token(1)},{ticket:'other'},{token:'PRIVATE'},{round:-1},{attempt:0},
    {phase:'__proto__'},{phase:'clarify'},{role:['review']},{state:'success'},{at:'2026-99-01T00:00:00Z'},
    {state:'answered',at:ago(2)}
  ]) {
    write('b.jsonl',[{...row,...invalid}])
    rejected()
  }
  const bad = write('b.jsonl',[null])
  rejected()
  fs.writeFileSync(bad,'PRIVATE')
  rejected()
  fs.truncateSync(bad,(8 << 20)+1)
  rejected()
  fs.unlinkSync(bad)
  fs.symlinkSync(file,bad)
  rejected()
  fs.unlinkSync(bad)
  fs.symlinkSync(source,bad)
  rejected(bad)
  fs.unlinkSync(bad)
  fs.symlinkSync(file,log)
  const before = fs.readFileSync(file,'utf8')
  assert.throws(() => importActivity(store,source))
  assert.deepEqual(roomActivity(store),[])
  assert.equal(fs.readFileSync(file,'utf8'),before)
})

test('untrusted local log fields never escape the projection',t => {
  const {store,log} = fixture(t)
  const valid = {...row,key:'a'.repeat(64),state:'answered',outcome:'PRIVATE'}
  fs.writeFileSync(log,[valid,{...valid,key:'b'.repeat(64),phase:'PRIVATE'}].map(item=>JSON.stringify(item)).join('\n')+'\n{"partial":')
  assert.deepEqual(roomActivity(store),[{...task,phase:task.role,state:'answered',at:row.at}])
})

test('adjacent activity windows attribute terminal events once and retain the true p95 over pooled timings',t => {
  const {store,source,write} = fixture(t)
  const timed = Array.from({length:20},(_,i) => [{...row,token:token(i+1),at:new Date(now-i-1).toISOString()},
    {...row,token:token(i+1),at:ago(0),state:i ? 'answered' : 'failed'}])
  write('room.jsonl',[...timed.flat(),...[48,95,96,-1].map((hours,i) => ({...row,at:ago(hours),token:token(i+30)}))])
  importActivity(store,source)
  const stats = activityStats(store,{now})
  assert.equal(stats.hours,48)
  assert.deepEqual(stats.current.stages.review,{samples:20,answered:19,failures:1,unknown:0,timed:20,durationMs:210,p95Ms:19})
  assert.equal(stats.previous.unknown,2)
  assert.equal(stats.previous.timed,0)
  assert.deepEqual(summarizeActivity(roomActivity(store),{now}),stats)
  for (const hours of [0,-1,NaN,'48']) assert.throws(() => activityStats(store,{hours}),RangeError)
})
