import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { roomActivity, importActivity } from '../src/activity.mjs'
import { readTickets, storage } from '../src/storage.mjs'
import { roomTask, roomSeat } from '../src/orca.mjs'
import { createInvoker } from '../src/invoke.mjs'

const seat = { groupId:'group', groupName:'My Team', botId:'reviewer', botName:'Factory Inspector', sessionId:'member' }
const ids = { messageId:'post', operationId:'turn', automationId:'schedule', runId:'run' }
const task = {
  ticket:{id:'T-1',kind:'readme',title:'Test @name token=PRIVATE_TITLE'}, role:'review',
  cwd:process.cwd(), attempt:1, round:0
}
const entry = { config:{}, team:{}, task, timeout:2000, permission:'read-only', prompt:'PRIVATE_BODY' }

function fixture(root) {
  const evidence = []
  const sends = []
  let polls = 0
  const run = (overrides={}, options={}) => roomTask({
    ...entry, root, task:{ ...task, recordDispatch:receipt=>evidence.push(receipt), ...options }
  }, {
    locate: () => seat,
    post: (target, request) => {
      assert.deepEqual(target, seat)
      const { token, prompt, promptFile } = request
      assert.match(token, /^SF_[0-9a-f]{32}$/)
      assert.ok(prompt.includes(token))
      assert.match(prompt,/T-1 · 独立评审 · readme/)
      assert.doesNotMatch(prompt,/PRIVATE_|@name|Test|＠name|工单标题/)
      assert.match(prompt,/独立核对候选变更/)
      assert.match(prompt,/第 1 次执行，第 1 轮。只读。/)
      const file = JSON.parse(prompt.match(/"[^"\n]+assignment.txt"/)[0])
      sends.push({ file, promptFile })
      assert.equal(statSync(file).mode & 0o777,0o600)
      assert.match(readFileSync(file,'utf8'),/PRIVATE_BODY/)
      assert.equal(readFileSync(promptFile,'utf8'),prompt)
      return {homeId:'control',requestId:'receipt'}
    },
    inspect: () => ({ automationId:'schedule' }),
    read: () => [null, ids, {...ids,text:'evidence\nPASS'}][polls++],
    wait: async () => {},
    ...overrides
  })
  const clean = () => {
    assert.equal(sends.length,1)
    for (const path of Object.values(sends[0])) assert.ok(!existsSync(path))
    assert.doesNotMatch(JSON.stringify(evidence),/PRIVATE_|assignment.txt|evidence/)
  }
  return { run, evidence, clean }
}

test('an owner scheduling request alone never completes a group task', async () => {
  const {run,evidence,clean} = fixture()
  assert.equal(await run(),'evidence\nPASS')
  assert.deepEqual(evidence.map(e => e.state),['requesting','requested','scheduled','posted','answered'])
  assert.deepEqual(evidence.at(-1),{ ...evidence.at(-1), ...seat, ...ids, ticket:'T-1', role:'review', state:'answered' })
  clean()
})

test('a fast turn must match the exact public handoff even if scheduling already disappeared', async () => {
  const {run,evidence,clean} = fixture()
  const answer = await run({
    inspect: () => assert.fail('already delivered'),
    read: (target, token, database, summary) => {
      assert.deepEqual(target,seat)
      assert.equal(database,undefined)
      assert.ok(summary.endsWith(token))
      assert.match(summary,/T-1 · 独立评审 · readme/)
      assert.doesNotMatch(summary,/sensitive|PRIVATE_/)
      return {...ids,text:'fast reply\nPASS'}
    }
  },{ticket:{...task.ticket,title:'sensitive client incident'}})
  assert.equal(answer,'fast reply\nPASS')
  assert.deepEqual(evidence.map(e=>e.state),['requesting','requested','posted','answered'])
  clean()
})

test('discovery and journal writes consume the same timeout before posting', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  for (const phase of ['locate','requesting']) {
    const {run} = fixture()
    await assert.rejects(run({
      locate: () => { if (phase === 'locate') now += entry.timeout; return seat },
      post: () => assert.fail('expired handoff cannot be sent')
    },{recordDispatch: () => { if (phase === 'requesting') now += entry.timeout }}), /超时/)
  }
})

test('a late or cancelled turn cannot be accepted after polling or final seat discovery', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  for (const phase of ['read','locate']) for (const abort of [false,true]) {
    const {run,evidence,clean} = fixture()
    const controller = new AbortController()
    const expire = () => { if (abort) controller.abort(); else now += entry.timeout }
    let calls = 0
    await assert.rejects(run({
      locate: () => { if (++calls === 2 && phase === 'locate') expire(); return seat },
      read: () => { if (phase === 'read') expire(); return {...ids,text:'late\nPASS'} }
    },{signal:controller.signal}), abort ? {name:'AbortError'} : /超时/)
    assert.ok(!evidence.some(e=>e.state==='answered'))
    clean()
  }
})

test('a changed room, mismatched automation, lost post or failed turn cannot approve or trigger a resend', async () => {
  let n=0
  for (const overrides of [
    {locate:()=>n++ ? {...seat,sessionId:'other'}: seat},
    {inspect:()=>({automationId:'another'})},
    {read:(()=>{let i=0;return ()=> i++ ? null : ids})()},
    {read:()=>({...ids, failure:'cancelled'})},
    {read:()=>({...ids,text:'x'.repeat(1024*1024+1)})}
  ]) {
    const {run,clean} = fixture()
    await assert.rejects(run(overrides),/变更|冲突|不可见|cancelled|过长/)
    clean()
  }
})

test('cancellation removes the local envelope without a second send', async () => {
  const ctrl=new AbortController()
  const {run,clean}=fixture()
  await assert.rejects(run({wait:async()=>ctrl.abort()},{signal:ctrl.signal}),{name:'AbortError'})
  clean()
})

test('Orca requires six pinned identities and refuses direct or per-role legacy assignments', async () => {
  assert.throws(()=>roomSeat({orcaTeam:{name:'Alpha'}},{},'spec'),/完整岗位/)
  const invoke = createInvoker(process.cwd(),{runner:'codex',runners:{review:'orca'},orcaBots:{review:'Bot'}},
    {name:'team',roles:{review:'review'}})
  await assert.rejects(invoke(task),/完整岗位/)
})

function workspace(t) {
  const home = mkdtempSync(join(tmpdir(),'factory-orca-'))
  const root = join(home,'project')
  const env = {HOME:process.env.HOME,FACTORY_HOME:process.env.FACTORY_HOME}
  process.env.HOME = home
  process.env.FACTORY_HOME = join(home,'factory')
  t.after(() => {
    for (const [key,value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home,{recursive:true,force:true})
  })
  mkdirSync(root)
  return root
}

test('a room dispatch is persisted at the coordinator, without leaking evidence or counting its later import',async t => {
  const root = workspace(t)
  mkdirSync(join(root,'.git'))
  const {run,evidence,clean} = fixture(root)
  const answer = await run({
    read: () => {
      const pending = roomActivity(storage(root))
      assert.equal(pending.length,1)
      assert.equal(pending[0].state,'unknown')
      return {...ids,text:'PRIVATE_REPLY'}
    }
  })
  assert.equal(answer,'PRIVATE_REPLY')
  clean()
  const store = storage(root)
  assert.equal(store.provider,'sqlite')
  assert.deepEqual(readTickets(store),[])
  assert.equal(existsSync(join(root,'.factory','state')),false)
  const log = readFileSync(join(store.dir,'activity.jsonl'),'utf8')
  assert.doesNotMatch(log,/PRIVATE|SF_|member|groupId|reviewer|My Team|messageId|token|evidence|assignment.txt/)
  const [result] = roomActivity(store)
  assert.equal(result.state,'answered')
  assert.equal(result.ticket,task.ticket.id)
  assert.equal(result.phase,task.role)
  assert.ok(result.durationMs >= 0)
  writeFileSync(join(root,'room.jsonl'),evidence.map(row=>JSON.stringify(row)).join('\n'))
  assert.deepEqual(importActivity(store,root),{imported:0,skipped:1})
  await assert.rejects(fixture(root).run({read:()=>({...ids,failure:'PRIVATE_ERROR'})}),/PRIVATE_ERROR/)
  assert.deepEqual(roomActivity(store).map(row=>row.state),['answered','failed'])
  assert.doesNotMatch(readFileSync(join(store.dir,'activity.jsonl'),'utf8'),/PRIVATE_ERROR/)
})

test('an unsafe activity file never blocks or resends a room task',async t => {
  const root = workspace(t)
  const store = storage(root,{create:true})
  assert.equal(store.provider,'files')
  const victim = join(root,'outside')
  writeFileSync(victim,'untouched')
  symlinkSync(victim,join(store.dir,'activity.jsonl'))
  const {run,clean} = fixture(root)
  assert.equal(await run(),'evidence\nPASS')
  clean()
  assert.equal(readFileSync(victim,'utf8'),'untouched')
})
