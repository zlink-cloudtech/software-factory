import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { roomTask, roomSeat } from '../src/orca.mjs'
import { createInvoker } from '../src/invoke.mjs'

const seat = { groupId:'group', groupName:'My Team', botId:'reviewer', botName:'Factory Inspector', sessionId:'member' }
const ids = { messageId:'post', operationId:'turn', automationId:'schedule', runId:'run' }
const task = {
  ticket:{id:'T-1',kind:'readme',title:'Test @name token=PRIVATE_TITLE'}, role:'review',
  cwd:process.cwd(), attempt:1, round:0
}
const entry = { config:{}, team:{}, task, timeout:2000, permission:'read-only', prompt:'PRIVATE_BODY' }

function fixture() {
  const evidence = []
  const sends = []
  let polls = 0
  const run = (overrides={}, options={}) => roomTask({
    ...entry, task:{ ...task, recordDispatch:receipt=>evidence.push(receipt), ...options }
  }, {
    locate: () => seat,
    post: (target, request) => {
      assert.deepEqual(target, seat)
      const { token, prompt, promptFile } = request
      assert.match(token, /^SF_[0-9a-f]{32}$/)
      assert.ok(prompt.includes(token))
      assert.match(prompt,/T-1 · 独立评审 · readme/)
      assert.doesNotMatch(prompt,/PRIVATE_|@name/)
      assert.match(prompt,/Test ＠name/)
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
  assert.throws(()=>roomSeat({orcaTeam:{name:'Alpha'}},{},'spec'),/六岗/)
  const invoke = createInvoker(process.cwd(),{runner:'codex',runners:{review:'orca'},orcaBots:{review:'Bot'}},
    {name:'team',roles:{review:'review'}})
  await assert.rejects(invoke(task),/六岗/)
})
