import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createInvoker } from '../src/invoke.mjs'
import { WORKFLOW } from '../src/contract.mjs'

const team = { name: 'example', roles: { spec: '规格', build: '开发', repair: '修复', review: '评审', approve: '审批' } }
const fixture = String.raw`
const fs = require('node:fs')
if ('ORCA_ENVIRONMENT' in process.env || 'ORCA_PAIRING_CODE' in process.env) process.exit(4)
const args = process.argv.slice(2)
const input = fs.readFileSync(0, 'utf8')
const role = process.env.FACTORY_ROLE
const handle = process.env.ORCA_TERMINAL_HANDLE
const send = role + '.send'
const id = 'message-' + role
const out = result => console.log(JSON.stringify({ ok: true, result }))
fs.appendFileSync(role + '.calls', JSON.stringify(args) + '\n')
if (args[1] === 'send') {
  fs.writeFileSync(send, input)
  if (handle === 'refused') {
    console.error(input)
    process.exit(1)
  }
  out({ messageId: handle === 'missing' ? '' : id })
} else if (args[1] === 'inbox') {
  if (input) process.exit(2)
  const first = JSON.parse(fs.readFileSync(role + '.calls','utf8').split('\n')[0])
  const bot = handle === 'pinned' ? 'Pay Inspector' : first[first.indexOf('--to') + 1].slice(4)
  const marker = fs.readFileSync(send, 'utf8').match(/^FACTORY_RESULT_[a-f0-9]+$/m)[0]
  const payload = JSON.stringify({ requestId: id, botAnswer: { from: bot } })
  const msg = { thread_id: id, to_handle: handle, payload, body: marker + '\nWRONG\nPASS' }
  const good = { ...msg, body: marker + '\r\n复核完成\r\n' + (role === 'approve' ? 'MERGE' : 'PASS') }
  out({ messages: [
    { ...msg, thread_id: 'other' }, { ...msg, to_handle: 'other' },
    { ...msg, payload: 'invalid JSON' },
    { ...msg, payload: JSON.stringify({requestId:'wrong', botAnswer:{from:bot}}) },
    { ...msg, payload: JSON.stringify({requestId:id, botAnswer:{from:'wrong'}}) },
    { ...msg, body: '正在执行\n' + msg.body }, { ...msg, body: marker + 'x\nWRONG\nPASS' },
    { ...msg, body: marker + '\n' },
    ...(handle === 'no-answer' ? [] : [good]),
    ...(handle === 'duplicate' ? [good] : []),
    ...(handle === 'conflict' ? [{ ...msg, body: marker + '\n存在缺陷\nHOLD' }] : [])
  ] })
} else process.exit(3)
`

function mock(t, handle = 'terminal-test', options = {}, bots) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "factory orca's test ")))
  const original = {
    PATH: process.env.PATH, ORCA_TERMINAL_HANDLE: process.env.ORCA_TERMINAL_HANDLE,
    ORCA_ENVIRONMENT: process.env.ORCA_ENVIRONMENT, ORCA_PAIRING_CODE: process.env.ORCA_PAIRING_CODE
  }
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(cwd, { recursive: true, force: true })
  })
  // Only the fixture can be resolved, never a real Orca installation.
  process.env.PATH = cwd
  process.env.ORCA_TERMINAL_HANDLE = handle
  writeFileSync(join(cwd, 'orca'), '#!' + process.execPath + '\n' + fixture, { mode: 0o755 })
  const invoke = createInvoker(cwd, { runner: 'orca', agentTimeoutMs: 10000, ...options }, { ...team, bots })
  return {
    run: role => invoke({ role, cwd, ticket: { id: 'GW', body: 'PRIVATE_DATA' } }),
    read: file => readFileSync(join(cwd, file), 'utf8'),
    cwd
  }
}

test('Orca sends one question per role and accepts only the exact matching final answer', async t => {
  const { run, read, cwd } = mock(t)
  const markers = new Set()
  for (const [role, bot] of Object.entries({
    spec: 'Factory Planner', build: 'Factory Builder', repair: 'Factory Fixer',
    review: 'Factory Inspector', approve: 'Factory Approver'
  })) {
    const result = await run(role)
    assert.equal(result.text, '复核完成\r\n' + (role === 'approve' ? 'MERGE' : 'PASS'))
    if (role === 'approve') assert.equal(result.verdict, 'MERGE')
    if (role === 'review') assert.equal(result.verdict, 'PASS')
    const body = read(role + '.send')
    const marker = body.match(/^FACTORY_RESULT_([a-f0-9]+)$/m)[1]
    markers.add(marker)
    assert.ok(body.includes('PRIVATE_DATA') && body.includes(cwd.replaceAll("'", "'\\''")))
    assert.ok(body.includes(['build', 'repair'].includes(role) ? '禁止自行提交' : '只读岗位'))
    const stage = WORKFLOW.find(step => step.role === role)
    assert.ok(body.includes(stage.output) && body.includes(stage.next))
    assert.match(body, /orca orchestration reply --id/)
    assert.deepEqual(read(role + '.calls').trim().split('\n').map(line => JSON.parse(line)), [
      ['orchestration','send','--from','terminal-test','--to','bot:' + bot,'--chat','new','--type','question',
        '--subject','Factory ' + role + ' ' + marker,'--body-file','-','--json'],
      ['orchestration','inbox','--terminal','terminal-test','--limit','100','--full','--json']
    ])
  }
  assert.equal(markers.size, 5)
})

test('Orca addresses a pinned ID and checks the role name in the reply', async t => {
  const { run, read } = mock(t, 'pinned', { orcaTeam:{prefix:'Pay'}, orcaBotIds:{review:'review-uuid'} })
  assert.equal((await run('review')).verdict, 'PASS')
  assert.match(read('review.calls'), /bot:review-uuid/)
})

test('Orca dispatch and inbox do not inherit remote selectors or pairing credentials', async t => {
  const { run, read } = mock(t)
  process.env.ORCA_ENVIRONMENT = 'paired-host'
  process.env.ORCA_PAIRING_CODE = 'fake-pairing-code'
  assert.equal((await run('review')).verdict, 'PASS')
  const calls = read('review.calls')
  assert.deepEqual(calls.trim().split('\n').map(line => JSON.parse(line)[1]), ['send', 'inbox'])
  assert.doesNotMatch(calls, /paired-host|fake-pairing-code/)
  assert.equal(process.env.ORCA_ENVIRONMENT, 'paired-host')
  assert.equal(process.env.ORCA_PAIRING_CODE, 'fake-pairing-code')
})

test('Orca accepts duplicate deliveries of a single approval', async t => {
  const { run } = mock(t, 'duplicate')
  assert.equal((await run('approve')).verdict, 'MERGE')
})

test('Orca refuses conflicting final approvals in the same batch without resending', async t => {
  const { run, read } = mock(t, 'conflict')
  await assert.rejects(run('approve'), /执行失败/)
  assert.equal(read('approve.calls').match(/"send"/g)?.length, 1)
})

test('Orca permits explicit per-role bot overrides', async t => {
  const { run, read } = mock(t, 'custom', {
    runner: 'codex', runners: { spec: 'orca', review: 'orca' }, orcaBots: { spec: '集成架构师' }
  }, { spec: '团队默认架构师', review: '独立质检员' })
  await run('spec')
  await run('review')
  assert.match(read('spec.calls'), /bot:集成架构师/)
  assert.match(read('review.calls'), /bot:独立质检员/)
})

test('Orca requires an originating terminal', async t => {
  const { run } = mock(t, '')
  await assert.rejects(run('spec'), /ORCA_TERMINAL_HANDLE/)
})

for (const handle of ['refused', 'missing', 'no-answer']) {
  test('Orca does not resend or expose prompt on ' + handle, async t => {
    const { run, read } = mock(t, handle, { agentTimeoutMs: handle === 'no-answer' ? 1200 : 10000 })
    await assert.rejects(run('review'), err => {
      assert.doesNotMatch(err.message, /PRIVATE_DATA/)
      assert.match(err.message, handle === 'no-answer' ? /超时/ : /执行失败/)
      return true
    })
    assert.equal(read('review.calls').match(/"send"/g)?.length, 1)
  })
}
