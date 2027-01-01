import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checked, scenario } from './fixture.mjs'

test('one worktree, separate children, a checked and fully reviewed candidate', async t => {
  const x = scenario(t)
  const original = x.git('rev-parse', 'HEAD')
  assert.equal((await x.start()).run.stage, 'product')
  for (const stage of ['confirm_spec', 'architect', 'design_review', 'build', 'check', 'review', 'ready']) {
    assert.equal((await x.step()).run.stage, stage)
  }
  const run = x.store.latest()
  const [candidate] = run.candidates
  assert.equal(candidate.review.fingerprint, candidate.check.fingerprint)
  assert.equal(candidate.review.fingerprint, run.fingerprint)
  assert.equal(candidate.check.exitCode, 0)
  assert.equal(x.git('rev-parse', 'HEAD'), original)
  assert.equal(x.git('diff', '--cached'), '')
  assert.equal(new Set(x.children.map(c => c.child)).size, 5)
  assert.equal(x.store.metrics().ready, 1)
  assert.deepEqual(x.store.history().map(e => e.revision), Array.from({ length: 14 }, (_, i) => i + 1))
  assert.equal((await x.call('factory_status', {}, x.signal)).matches, true)
  x.write('sum.js', 'another change')
  assert.equal((await x.call('factory_status', {}, x.signal)).matches, false)
  await assert.rejects(x.step(), { code: 'TERMINAL' })
})

test('a failed check requires a fresh candidate and rerun before review', async t => {
  let n = 0
  const x = scenario(t, { check: async () => checked(n++ === 0 ? 1 : 0) })
  await x.start()
  for (const stage of ['confirm_spec', 'architect', 'design_review', 'build', 'check', 'repair', 'check', 'review', 'ready']) {
    assert.equal((await x.step()).run.stage, stage)
  }
  const [first, second] = x.store.latest().candidates
  assert.equal(first.review, null)
  assert.notEqual(first.fingerprint, second.fingerprint)
  assert.notEqual(first.writer, second.writer)
  assert.equal(x.store.metrics().checkFailures, 1)
})

test('state, role, confirmation and exit code cannot be supplied by a caller', async t => {
  const x = scenario(t)
  await x.start('private request')
  const initial = x.target()
  await assert.rejects(x.start(), { code: 'ACTIVE' })
  for (const args of [{ stage: 'ready' }, { allowed: true }, { exitCode: 0 }, { answer: 'skip' }]) {
    await assert.rejects(x.step(args), { code: 'INVALID_INPUT' })
  }
  const foreign = x.service('other')
  const status = await foreign('factory_status', {}, x.signal)
  assert.ok(!JSON.stringify(status).includes('private request'))
  await assert.rejects(foreign('factory_step', initial, x.signal), { code: 'NOT_OWNER' })
  await x.step()
  await assert.rejects(x.step(initial), { code: 'STALE' })
  assert.equal(x.children.length, 1)
})

test('drift during or between stages never inherits a pass', async t => {
  const x = scenario(t)
  await x.start()
  await x.toBuild()
  await x.step()
  const before = x.store.latest().fingerprint
  x.write('sum.js', 'module.exports = (a, b) => a - b\n')
  assert.equal((await x.step()).run.reason, 'DRIFT')
  assert.equal(x.store.latest().fingerprint, before)
  assert.equal(x.store.latest().candidates[0].check, null)
  assert.match(readFileSync(join(x.root, 'sum.js'), 'utf8'), /a - b/)
  await assert.rejects(x.start(), { code: 'ACTIVE' })
  await assert.rejects(x.call('factory_close', x.target(), x.signal), { code: 'AUTH_REQUIRED' })
  x.host.confirm = async () => 'allowed-once'
  assert.equal((await x.service('new')('factory_close', x.target(), x.signal)).run.stage, 'closed')
})
