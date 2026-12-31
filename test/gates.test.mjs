import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { digest } from '../src/identity.mjs'
import { validateInput, verdict } from '../src/core/rules.mjs'
import { checked, plan, review, scenario } from './fixture.mjs'

test('only a response to an outstanding question can enter the next planning attempt', async t => {
  const x = scenario(t)
  await x.start()
  const original = x.host.delegate
  const question = 'Should negative operands be included?'
  x.host.delegate = async ({ childId }) => ({ child: digest(childId), output: { question, tasks: [], criteria: [] } })
  const waiting = await x.step()
  assert.equal(waiting.run.stage, 'clarify')
  assert.equal(waiting.question, question)
  assert.equal(waiting.plan, null)
  for (const attrs of [{}, { answer: '' }, { answer: 'yes', approve: true }]) {
    await assert.rejects(x.step(attrs), { code: 'INVALID_INPUT' })
  }
  const answer = 'Yes, include negative operands.'
  x.host.delegate = ctx => {
    assert.deepEqual(ctx.run.clarifications, [{ question, answer }])
    return original(ctx)
  }
  const response = await x.step({ answer })
  assert.equal(response.run.stage, 'build')
  assert.equal(response.question, null)
  await assert.rejects(x.step({ answer }), { code: 'INVALID_INPUT' })
})

test('repeated clarification is bounded and never enables an unplanned write', async t => {
  const x = scenario(t, {
    delegate: async ({ childId }) => ({ child: digest(childId), output: { question: 'More?', tasks: [], criteria: [] } })
  })
  await x.start()
  await x.step()
  for (let i = 0; i < 2; i++) assert.equal((await x.step({ answer: 'reply' })).run.stage, 'clarify')
  const result = await x.step({ answer: 'last reply' })
  assert.equal(result.run.reason, 'CLARIFY_LIMIT')
  assert.equal(result.run.recoverable, false)
  assert.equal(x.git('status', '--porcelain'), '')
})

test('malformed or conflicting plan output is never used', async t => {
  for (const output of [
    { ...plan, question: 'one more?' }, { ...plan, criteria: [...plan.criteria, ...plan.criteria] },
    { ...plan, tasks: [] }, { ...plan, stage: 'ready' }, 'done'
  ]) {
    const x = scenario(t, { delegate: async ({ childId }) => ({ child: digest(childId), output }) })
    await x.start()
    assert.equal((await x.step()).run.reason, 'BAD_RESULT')
    assert.equal(x.store.latest().plan, null)
    await assert.rejects(x.step(), { code: 'BLOCKED' })
    await assert.rejects(x.call('factory_resume', x.target(), x.signal), { code: 'NOT_RECOVERABLE' })
  }
})

test('empty writes, missing write observations and substituted children leave no candidate', async t => {
  for (const fault of ['NO_CHANGE', 'WRITE_MISMATCH', 'BAD_RESULT']) {
    const x = scenario(t)
    await x.start()
    await x.step()
    const original = x.host.delegate
    x.host.delegate = async ctx => {
      if (fault === 'BAD_RESULT') return { ...await original(ctx), child: digest('wrong child') }
      if (fault === 'WRITE_MISMATCH') x.write('sum.js', 'no witness')
      return { child: digest(ctx.childId), output: { summary: 'claim' } }
    }
    const result = await x.step()
    assert.equal(result.run.reason, fault)
    assert.equal(result.candidate, null)
  }
})

test('blocked implementation reports potential local edits and offers closure only after inspection', async t => {
  const x = scenario(t)
  await x.start()
  await x.step()
  const delegate = x.host.delegate
  x.host.delegate = async ctx => {
    const result = await delegate(ctx)
    return { ...result, output: { summary: 'x'.repeat(2001) } }
  }
  const response = await x.step()
  assert.equal(response.run.stage, 'blocked')
  assert.equal(response.run.recoverable, false)
  assert.equal(response.candidate, null)
  assert.equal(response.blocker.code, 'BAD_RESULT')
  assert.equal(response.blocker.stage, 'build')
  assert.match(response.blocker.message, /可能已修改工作树.*未登记新候选.*不支持恢复.*授权关闭/)
  assert.equal(x.git('status', '--porcelain'), 'M sum.js')
  assert.deepEqual((await x.call('factory_status', {}, x.signal)).blocker, response.blocker)
  await assert.rejects(x.call('factory_resume', x.target(), x.signal), { code: 'NOT_RECOVERABLE' })
  assert.ok(x.store.history().every(event => event.exitCode === null && event.verdict === null))
})

test('a project check that changes its own candidate, index or branch cannot pass it', async t => {
  for (const edit of [x => x.write('sum.js', 'changed'), x => x.git('add', 'sum.js'),
    x => x.git('switch', '-q', '-c', 'moved')]) {
    const x = scenario(t)
    await x.start()
    await x.step()
    await x.step()
    x.host.check = async () => { edit(x); return checked() }
    const result = await x.step()
    assert.equal(result.run.reason, 'DRIFT')
    assert.equal(result.candidate.check, null)
  }
})

test('an incomplete, duplicate, invented or non-boolean review cannot pass', () => {
  const [row] = review.evidence
  const expected = { criteria: [{ id: 'A' }, { id: 'B' }] }
  const b = { ...row, id: 'B' }
  for (const evidence of [[], [row], [row, row], [row, { ...b, id: 'C' }]]) {
    assert.throws(() => verdict(expected, { evidence, findings: [] }), { code: 'REVIEW_INCOMPLETE' })
  }
  for (const change of [{ reason: '   ' }, { satisfied: 'yes' }, { approved: true }]) {
    assert.throws(() => verdict(plan, { ...review, evidence: [{ ...row, ...change }] }), { code: 'BAD_RESULT' })
  }
  assert.equal(verdict(expected, { evidence: [b, row], findings: [] }), 'pass')
  assert.equal(verdict(plan, { ...review, evidence: [{ ...row, satisfied: false }] }), 'changes')
})

test('a positive review without all candidate files stays blocked', async t => {
  const x = scenario(t)
  await x.start()
  await x.step()
  await x.step()
  await x.step()
  const original = x.host.delegate
  x.host.delegate = async ctx => ({ ...await original(ctx), inspected: new Set() })
  const result = await x.step()
  assert.equal(result.run.reason, 'REVIEW_INCOMPLETE')
  assert.equal(result.candidate.review, null)
})

test('a finding requires a new write, a fresh check and an independent re-review', async t => {
  const x = scenario(t)
  await x.start()
  const original = x.host.delegate
  x.host.delegate = async ctx => {
    const response = await original(ctx)
    if (ctx.run.stage === 'review' && ctx.run.candidates.length === 1) response.output.findings.push('Add a case')
    return response
  }
  for (const stage of ['build', 'check', 'review', 'repair', 'check', 'review', 'ready']) {
    assert.equal((await x.step()).run.stage, stage)
  }
  const [a, b] = x.store.latest().candidates
  assert.notEqual(a.review.reviewer, b.review.reviewer)
  assert.equal(a.review.verdict, 'changes')
  assert.equal(b.review.verdict, 'pass')
  assert.notEqual(a.check.fingerprint, b.check.fingerprint)
  assert.equal(x.store.metrics().reviewChanges, 1)
  assert.equal(x.store.metrics().checkFailures, 0)
  const verdicts = x.store.history().filter(e => e.verdict).map(e => [e.verdict, e.round, e.nextStage])
  assert.deepEqual(verdicts, [['changes', 1, 'repair'], ['pass', 2, 'ready']])
})

test('the final non-zero check counts as a failed check even when repair is exhausted', async t => {
  const x = scenario(t, { check: async () => checked(2) })
  await x.start()
  for (const stage of ['build', 'check', 'repair', 'check', 'repair', 'check', 'blocked']) {
    assert.equal((await x.step()).run.stage, stage)
  }
  const last = x.store.history().at(-1)
  assert.equal(last.exitCode, 2)
  assert.equal(last.reason, 'REPAIR_LIMIT')
  assert.equal(last.round, 3)
  const summary = x.store.metrics()
  assert.equal(summary.repairs, 2)
  assert.equal(summary.checkFailures, 3)
  assert.equal(summary.blocked, 1)
  assert.equal(summary.ready, 0)
  assert.equal(summary.stages.find(s => s.stage === 'check').attempts, 3)
  await assert.rejects(x.call('factory_resume', x.target(), x.signal), { code: 'NOT_RECOVERABLE' })
})

test('arguments are closed, typed and bounded before reaching the host', () => {
  const id = randomUUID()
  for (const [tool, args] of [
    ['factory_start', { request: 'x'.repeat(4001) }], ['factory_status', { id }],
    ['factory_files', { offset: -1 }], ['factory_diff', { offset: 1.1, path: 'sum.js' }],
    ['factory_step', { id, revision: 0 }], ['factory_close', { id, revision: 1, allowed: true }],
    ['factory_resume', { id: 'x', revision: 1 }], ['factory_step', null], ['factory_approve', {}]
  ]) assert.throws(() => validateInput(tool, args), { code: 'INVALID_INPUT' })
})
