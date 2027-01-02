import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { FactoryError } from '../src/core/errors.mjs'
import { scenario } from './fixture.mjs'

async function crash(t, x, stage) {
  const before = x.target()
  const child = fork(new URL('crash-probe.mjs', import.meta.url), [], {
    cwd: x.root, env: x.env, execArgv: [], timeout: 10_000, silent: true
  })
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill() })
  const exit = once(child, 'exit')
  const [message] = await Promise.race([once(child, 'message'), exit])
  assert.equal(message, stage)
  const during = await x.call('factory_status', {}, x.signal)
  assert.equal(during.run.revision, before.revision + 1)
  assert.ok(during.run.pendingSince)
  await assert.rejects(x.step(), { code: 'BUSY' })
  await assert.rejects(x.call('factory_close', x.target(), x.signal), { code: 'BUSY' })
  child.kill('SIGKILL')
  assert.deepEqual(await exit, [null, 'SIGKILL'])
  assert.equal(x.store.history().at(-1).kind, 'started')
  const metrics = x.store.metrics()
  assert.equal(metrics.active, 1)
  assert.equal(metrics.pending, 1)
  assert.ok(metrics.stages.every(row => row.stage !== stage))
  await assert.rejects(x.start(), { code: 'ACTIVE' })
  await assert.rejects(x.step(before), { code: 'STALE' })
}

test('a killed host cannot roll back a start or replay it without fresh human consent', async t => {
  const x = scenario(t)
  await x.start()
  await crash(t, x, 'product')
  const blocked = await x.step()
  assert.equal(blocked.run.reason, 'INTERRUPTED')
  assert.equal(x.children.length, 0)
  const target = x.target()
  const resume = () => x.call('factory_resume', target, x.signal)
  await assert.rejects(x.service('other')('factory_resume', target, x.signal), { code: 'NOT_OWNER' })
  for (const denial of ['allowed', 'allowed-session', 'rejected', undefined]) {
    x.host.confirm = async () => denial
    await assert.rejects(resume(), { code: 'AUTH_REQUIRED' })
    assert.deepEqual(x.target(), target)
  }
  x.host.confirm = async (action, run) => {
    assert.equal(action, 'resume')
    assert.equal(run.id, target.id)
    assert.equal(run.revision, target.revision)
    assert.ok(!('request' in run))
    return 'allowed-once'
  }
  assert.equal((await resume()).run.stage, 'product')
  assert.equal(x.children.length, 0)
  await assert.rejects(resume(), { code: 'STALE' })
  assert.equal((await x.step()).run.stage, 'confirm_spec')
  assert.equal(x.children.length, 1)
  assert.deepEqual(x.store.history().map(e => e.kind), ['created', 'started', 'blocked', 'resumed', 'started', 'finished'])
})

test('a crash after a partial write preserves the files and prevents automatic or approved replay', async t => {
  const x = scenario(t)
  await x.start()
  await x.toBuild()
  await crash(t, x, 'build')
  const actions = []
  x.host.confirm = async action => { actions.push(action); return 'allowed-once' }
  await assert.rejects(x.call('factory_resume', x.target(), x.signal), { code: 'DRIFT' })
  assert.deepEqual(actions, [])
  const other = x.service('new main')
  const { run } = await other('factory_close', x.target(), x.signal)
  assert.equal(run.stage, 'closed')
  assert.deepEqual(actions, ['close'])
  assert.equal(readFileSync(join(x.root, 'sum.js'), 'utf8'), 'unfinished change\n')
  assert.equal(x.store.metrics().closed, 1)
  await assert.rejects(x.start(), { code: 'DIRTY' })
  await assert.rejects(x.call('factory_close', x.target(), x.signal), { code: 'TERMINAL' })
})

test('resume rechecks files after authorization and cancellation never becomes consent', async t => {
  const x = scenario(t)
  await x.start()
  const controller = new AbortController()
  x.host.delegate = async () => { controller.abort(); return {} }
  assert.equal((await x.step({}, controller.signal)).run.reason, 'CANCELLED')
  const before = x.target()
  const cancel = new AbortController()
  x.host.confirm = async () => { cancel.abort(); return 'allowed-once' }
  await assert.rejects(x.call('factory_close', before, cancel.signal), { code: 'CANCELLED' })
  x.host.confirm = async () => { x.write('new.txt', 'changed'); return 'allowed-once' }
  await assert.rejects(x.call('factory_resume', before, x.signal), { code: 'DRIFT' })
  assert.deepEqual(x.target(), before)
})

for (const reason of ['CONFIG_INVALID', 'MODEL_UNAVAILABLE']) {
  test(reason + ' permits an authorized retry only on an unchanged worktree', async t => {
    const x = scenario(t, { selectModel() { throw new FactoryError(reason) } })
    await x.start()
    const { run } = await x.step()
    assert.equal(run.reason, reason)
    assert.equal(run.recoverable, true)
    const target = x.target()
    const resume = () => x.call('factory_resume', target, x.signal)
    await assert.rejects(resume(), { code: 'AUTH_REQUIRED' })
    x.host.confirm = async () => 'allowed-once'
    const path = join(x.root, 'sum.js')
    const original = readFileSync(path)
    x.write('sum.js', 'changed')
    await assert.rejects(resume(), { code: 'DRIFT' })
    x.write('sum.js', original)
    delete x.host.selectModel
    assert.equal((await resume()).run.stage, 'product')
    assert.equal(x.children.length, 0)
    assert.equal((await x.step()).run.stage, 'confirm_spec')
  })
}

test('failed final persistence leaves a pending record and never returns ready', async t => {
  const x = scenario(t)
  await x.start()
  for (const stage of ['confirm_spec', 'architect', 'design_review', 'build', 'check', 'review']) assert.equal((await x.step()).run.stage, stage)
  const exclusive = x.store.exclusive
  const failure = Error('simulated disk fault')
  x.store.exclusive = fn => exclusive(tx => fn({
    ...tx,
    commit(run, event) {
      if (run.stage === 'ready') throw failure
      return tx.commit(run, event)
    }
  }))
  await assert.rejects(x.step(), failure)
  assert.equal(x.store.latest().pending.stage, 'review')
  assert.equal(x.store.metrics().ready, 0)
  assert.equal((await x.step()).run.reason, 'INTERRUPTED')
  assert.equal(x.children.filter(c => c.stage === 'review').length, 1)
})
