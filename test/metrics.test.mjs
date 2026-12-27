import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { metrics } from '../src/metrics.mjs'

const now = Date.parse('2026-01-10T00:00:00Z')
const ago = hours => new Date(now - hours * 3600000).toISOString()
const build = {stage:'build',ok:true,durationMs:1,at:ago(0)}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'factory-metrics-'))
  t.after(() => fs.rmSync(root,{recursive:true,force:true}))
  const runs = path.join(root,'.factory/state/runs')
  function write(id,n,rows) {
    const dir = path.join(runs,id,String(n))
    fs.mkdirSync(dir,{recursive:true})
    const file = path.join(dir,'metrics.jsonl')
    fs.writeFileSync(file,rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n'))
    return file
  }
  return {root,runs,write}
}

test('two adjacent windows cover all attempts once and keep missing usage distinct from zero',t => {
  const {root,write} = fixture(t)
  const series = Array.from({length:20},(_,i) => ({...build,durationMs:20-i,ok:i!==0}))
  series[0].usage = {inputTokens:7,steps:0,cachedInputTokens:2}
  series[1].usage = {inputTokens:3,steps:-1,cachedInputTokens:'4',outputTokens:null}
  write('A',1,series.slice(0,9))
  write('A',2,series.slice(9))
  write('B',1,[-1,48,95,96,97].map(h => ({...build,at:ago(h)})))
  const {hours,current,previous} = metrics(root,[{id:'A'},{id:'A'},{id:'B'}],{now})
  assert.equal(hours,48)
  assert.deepEqual([previous.from,previous.to,current.from,current.to],[ago(96),ago(48),ago(48),ago(0)])
  assert.deepEqual(current.stages.build,{
    samples:20,failures:1,durationMs:210,p95Ms:19,usage:{
      inputTokens:{total:10,coverage:2},outputTokens:{total:null,coverage:0},
      cachedInputTokens:{total:2,coverage:1},steps:{total:0,coverage:1}
    }
  })
  assert.equal(previous.stages.build.samples,2)
  assert.equal(previous.stages.build.usage.inputTokens.total,null)
  assert.deepEqual(metrics(root,[{id:'B'}],{now,hours:12}).previous.stages,{})
})

test('malformed records and unknown stages never expose raw ticket or worker data',t => {
  const {root,write} = fixture(t)
  write('SECRET',1,['not-json',null,...[
    {stage:'SECRET'},{stage:'__proto__'},{stage:['build']},{ok:'false'},{at:0},{at:'2026-01-10'},
    {durationMs:-1},{durationMs:'2'},{at:'2026-77-99T00:00:00Z'}
  ].map(extra => ({...build,...extra})),
  {...build,stage:'spec-gate',error:'SECRET',usage:{steps:2,raw:'SECRET'}},'{"at":'])
  const report = metrics(root,[{id:'SECRET',title:'SECRET'}],{now})
  assert.deepEqual(Object.keys(report.current.stages),['spec-gate'])
  assert.equal(report.current.stages['spec-gate'].usage.steps.total,2)
  assert.doesNotMatch(JSON.stringify(report),/SECRET|not-json/)
})

test('old runs, oversized files, non-ticket paths and symlinks are ignored',t => {
  const {root,runs,write} = fixture(t)
  const tickets = [{id:'A'},{id:'link'},{id:'../escape'},null]
  const empty = metrics(root,tickets,{now})
  const file = write('unused',1,[build])
  write('../escape',1,[build])
  write('A','01',[build])
  fs.truncateSync(write('A',2,[build,'']),(8 << 20)+1)
  fs.mkdirSync(path.join(runs,'A','3'))
  fs.symlinkSync(file,path.join(runs,'A','3','metrics.jsonl'))
  fs.symlinkSync(path.dirname(file),path.join(runs,'A','4'))
  fs.symlinkSync(path.join(runs,'unused'),path.join(runs,'link'))
  fs.mkdirSync(path.join(runs,'A','5'))
  assert.deepEqual(metrics(root,tickets,{now}),empty)
  fs.renameSync(runs,runs+'-real')
  fs.symlinkSync(runs+'-real',runs)
  assert.deepEqual(metrics(root,[{id:'unused'}],{now}),empty)
  for (const hours of [0,-1,'1',Infinity]) assert.throws(() => metrics(root,[],{hours}),RangeError)
})
