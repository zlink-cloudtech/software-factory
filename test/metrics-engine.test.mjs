import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { enqueue, retry, run } from '../src/engine.mjs'
import { specReply } from './worker-fixture.mjs'

const bin = fileURLToPath(new URL('../bin/factory.mjs',import.meta.url))
const secret = 'PRIVATE_WORKER_DATA'

function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'factory-metrics-engine-')))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const git = (...args) => execFileSync('git',args,{cwd:root,stdio:'pipe'})
  git('init','-b','main')
  git('config','user.email','factory@example.invalid')
  git('config','user.name','Factory test')
  git('config','core.hooksPath','/dev/null')
  git('config','commit.gpgsign','false')
  mkdirSync(join(root,'.factory/state'),{recursive:true}) // Legacy file-backed evidence.
  writeFileSync(join(root,'.gitignore'),'.factory/state/\n')
  git('add','.gitignore')
  git('commit','-m','seed')
  enqueue(root,{id:'A',title:secret,body:secret})
  return root
}

function report(root,attempt) {
  const file = join(root,'.factory/state/runs/A',String(attempt),'metrics.jsonl')
  const raw = readFileSync(file,'utf8')
  assert.ok(!raw.includes(secret))
  for (const row of raw.trim().split('\n').map(line => JSON.parse(line))) {
    assert.ok(Object.keys(row).every(k => ['at','stage','ok','durationMs','usage'].includes(k)))
    assert.ok(Number.isSafeInteger(row.durationMs) && row.durationMs >= 0)
    for (const [name,value] of Object.entries(row.usage ?? {})) {
      assert.ok(['inputTokens','outputTokens','cachedInputTokens','steps'].includes(name))
      assert.ok(Number.isSafeInteger(value) && value >= 0)
    }
  }
  const output = execFileSync(process.execPath,[bin,'metrics','--hours','12'],{cwd:root,encoding:'utf8'})
  assert.ok(!output.includes(secret))
  const {hours,current,previous} = JSON.parse(output)
  assert.equal(hours,12)
  assert.deepEqual(previous.stages,{})
  return current.stages
}

test('factory metrics counts rejected handoffs, worker failures and checks across retries without recording text',async t => {
  const root = project(t)
  const config = {
    baseBranch:'main',concurrency:1,issues:{provider:'none'},maxRepairs:1,
    check:[process.execPath,'-e',`console.log('${secret}'); if (require('node:fs').readFileSync('result','utf8') !== 'fixed') process.exit(1)`]
  }
  const invoke = async input => {
    const {phase,role,cwd,attempt} = input
    if (phase === 'tech' && attempt === 1) return {text:JSON.stringify({tasks:[],goal:secret})}
    if (phase) return specReply(input)
    if (role === 'build' && attempt === 2) throw Error(secret)
    if (role === 'review') return {text:secret,get usage() { throw Error(secret) }}
    writeFileSync(join(cwd,'result'),role === 'build' ? 'broken' : 'fixed')
    return {text:secret,usage:{inputTokens:17,outputTokens:secret,cachedInputTokens:0,steps:2,debug:secret}}
  }
  const [held] = await run(root,config,invoke)
  assert.equal(held.state,'held',held.error)
  assert.match(held.error,/Technical Plan/)
  const first = report(root,1)
  assert.equal(first.tech.failures,3)
  const summary = execFileSync(process.execPath,[bin,'retro'],{cwd:root,encoding:'utf8'})
  assert.match(summary,/\| tech \| 6 \| 3 \|/)
  assert.ok(!summary.includes(secret))
  assert.equal(first.build,undefined)

  retry(root,'A')
  const [failed] = await run(root,config,invoke)
  assert.equal(failed.state,'failed',failed.error)
  assert.equal(report(root,2).build.failures,1)

  retry(root,'A')
  const [done] = await run(root,config,invoke)
  assert.equal(done.state,'merged',done.error)
  const stages = report(root,3)
  const counts = Object.fromEntries(Object.entries(stages).map(([stage,s]) => [stage,[s.samples,s.failures]]))
  assert.deepEqual(counts,{
    spec:[1,0],clarify:[1,0],tech:[8,3],'spec-check':[3,0],'spec-gate':[3,0],
    build:[2,1],check:[2,1],repair:[1,0],review:[1,0],'integration-check':[1,0],integrate:[1,0]
  })
  assert.deepEqual(stages.build.usage,{
    inputTokens:{total:17,coverage:1},outputTokens:{total:null,coverage:0},
    cachedInputTokens:{total:0,coverage:1},steps:{total:2,coverage:1}
  })
  assert.deepEqual(stages.review.usage.steps,{total:null,coverage:0})
})
