import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { validateDesign } from '../src/core/design.mjs'
import { digest } from '../src/identity.mjs'
import { permitted } from '../src/local/workspace.mjs'
import { checked, design, designReview, plan, planReadPaths, scenario } from './fixture.mjs'

const task = (id, iteration, round, dependsOn, criteria = ['A']) => ({
  ...design.tasks[0], id, iteration, round, dependsOn, criteria, writePaths: [id + '.js'], testPaths: []
})
const product = { ...plan, criteria: [...plan.criteria, { id: 'B', text: 'Signs', verify: 'Test negatives' }] }
const schedule = {
  ...design, impacts: ['subsystem', 'service', 'module'].map(level => ({ ...design.impacts[0], level })),
  iterations: [...design.iterations, { goal: 'Negative integers', completion: 'Signed sum', criteria: ['B'] }],
  tasks: [task('api', 1, 1, []), task('left', 1, 2, ['api']), task('right', 1, 2, ['api']),
    task('sign', 2, 1, ['left', 'right'], ['B'])]
}

test('architecture gate verifies impact sources, coverage, ownership, order and tests', () => {
  const validate = (p, testsFirst = false) =>
    validateDesign({ request: 'sum', testsFirst }, p, product, planReadPaths, path => permitted(path, true))
  validate(schedule)
  assert.throws(() => validate(schedule, true), { code: 'BAD_RESULT' })
  for (const mutate of [
    p => { p.impacts[0].source = 'never-read.js' },
    p => { p.iterations[1].criteria = ['A'] },
    p => { p.tasks[3].criteria = ['A'] },
    p => { p.tasks[0].dependsOn = ['sign'] },
    p => { p.tasks[0].dependsOn = ['missing'] },
    p => { p.tasks[2].dependsOn = ['left'] },
    p => { p.tasks[2].id = 'left' },
    p => { p.tasks[3].round = 2 },
    p => { p.tasks[2].writePaths = ['LEFT.js'] },
    p => { p.tasks[2].writePaths = ['left.js'] },
    p => { p.tasks[2].writePaths = ['../left.js'] },
    p => { p.tasks[2].writePaths = ['package.json'] },
    p => { p.tasks[2].testPaths = ['other.test.js'] }
  ]) {
    const p = structuredClone(schedule)
    mutate(p)
    assert.throws(() => validate(p), { code: 'BAD_RESULT' })
  }
})

test('confirmation is bound to an exact spec version and cannot be inferred from text', async t => {
  const x = scenario(t)
  await x.start()
  await x.step()
  const before = x.target()
  const confirm = x.host.ask
  let previous
  x.host.ask = async q => {
    assert.match(q.detail, /Add both operands/)
    previous = q.id
    return { answers: [{ id: q.id, selected: [] }] }
  }
  await assert.rejects(x.step(), { code: 'CLARIFY_UNANSWERED' })
  assert.deepEqual(x.target(), before)
  x.host.ask = async q => ({ answers: [{ id: q.id, selected: [], custom: q.options[0].label }] })
  assert.equal((await x.step()).run.stage, 'product')
  assert.equal((await x.step()).run.specVersion, 2)
  x.host.ask = q => confirm({ ...q, id: previous })
  await assert.rejects(x.step(), { code: 'CLARIFY_UNANSWERED' })
  x.host.ask = confirm
  assert.equal((await x.step()).run.confirmed, true)
  assert.equal(x.git('status', '--porcelain'), '')
})

test('design review returns to product or retries architect twice without granting writes', async t => {
  for (const productIssue of [false, true]) {
    const x = scenario(t)
    const original = x.host.delegate
    x.host.delegate = async ctx => {
      const result = await original(ctx)
      if (ctx.run.stage === 'design_review') {
        if (productIssue) result.output.productIssues = ['Which sign?']
        else result.output.findings = ['Uncovered dependency']
      }
      return result
    }
    await x.start()
    await x.step()
    await x.step()
    for (let i = 0; i < (productIssue ? 1 : 3); i++) {
      assert.equal((await x.step()).run.stage, 'design_review')
      const result = await x.step()
      assert.equal(result.run.stage, productIssue ? 'product' : i === 2 ? 'blocked' : 'architect')
      if (productIssue) assert.equal((await x.step()).run.stage, 'confirm_spec')
      if (i === 2) assert.equal(result.run.reason, 'DESIGN_LIMIT')
    }
    assert.equal(x.git('status', '--porcelain'), '')
  }
})

function multi(t, capacity = 2) {
  const x = scenario(t, { capacity: () => capacity })
  let concurrent = 0
  const evidence = []
  const checks = []
  x.host.check = async () => {
    assert.equal(concurrent, 0)
    checks.push(x.store.latest().cursor)
    return checked()
  }
  x.host.delegate = async ({ run, childId, view, task }) => {
    const child = digest(childId)
    const output = { product, architect: schedule, design_review: designReview }[run.stage]
    if (output) return { child, output, readPaths: planReadPaths }
    if (run.stage === 'review') {
      const ids = run.cursor.iteration === 1 ? ['A'] : ['A', 'B']
      evidence.push(ids)
      return { child, inspected: new Set(run.candidates.at(-1).files.map(f => f.path)), output: {
        evidence: ids.map(id => ({ id, satisfied: true, reason: 'checked diff' })), findings: []
      } }
    }
    const path = task.writePaths[0]
    concurrent++
    if (concurrent === 2) x.overlapped = true
    assert.throws(() => view.allow('sum.js', true), { code: 'UNSAFE_PATH' })
    if (task.id === 'left' || task.id === 'right') {
      const sibling = task.id === 'left' ? 'right.js' : 'left.js'
      assert.throws(() => view.allow(sibling), { code: 'UNSAFE_PATH' })
      assert.throws(() => view.allow(sibling, true), { code: 'UNSAFE_PATH' })
    }
    await new Promise(resolve => setTimeout(resolve, 12))
    view.allow(path, true)
    x.write(path, task.id)
    view.record(path, { path: join(x.root, path), after: task.id })
    concurrent--
    return { child, output: { summary: task.id } }
  }
  return Object.assign(x, { evidence, checks })
}

for (const capacity of [1, 2]) {
  test('three checked rounds, two cumulative reviews and one delivery at capacity ' + capacity, async t => {
    const x = multi(t, capacity)
    await x.start()
    await x.toBuild()
    for (const stage of ['check', 'build', 'check', 'review', 'build', 'check', 'review', 'ready']) {
      const result = await x.step()
      assert.equal(result.run.stage, stage, JSON.stringify(result.run))
    }
    assert.equal(Boolean(x.overlapped), capacity === 2)
    assert.deepEqual(x.checks.map(c => [c.iteration, c.round]), [[1, 1], [1, 2], [2, 1]])
    assert.deepEqual(x.evidence, [['A'], ['A', 'B']])
    const metrics = x.store.metrics()
    assert.deepEqual([metrics.repairs, metrics.tasks, metrics.iterations, metrics.peakParallelism], [0, 4, 2, capacity])
    assert.equal((await x.call('factory_status', {}, x.signal)).matches, true)
  })
}

test('a parallel failure retains partial edits, never checks the failed round or advances dependents', async t => {
  const x = multi(t)
  await x.start()
  await x.toBuild()
  await x.step()
  await x.step()
  const original = x.host.delegate
  x.host.delegate = async ctx => {
    if (ctx.task.id === 'right') throw Error('failed')
    return original(ctx)
  }
  const response = await x.step()
  assert.equal(response.run.reason, 'HOST_FAILURE')
  assert.equal(x.store.latest().block.jobs.length, 2)
  assert.equal(x.checks.length, 1)
  assert.equal(response.run.rounds, 1)
  assert.match(x.git('status', '--porcelain'), /left.js/)
  await assert.rejects(x.call('factory_resume', x.target(), x.signal), { code: 'DRIFT' })
})

test('a clean escalation invalidates dispatch and requires another independent review', async t => {
  const x = scenario(t)
  await x.start()
  await x.toBuild()
  const original = x.host.delegate
  x.host.delegate = async ctx => ({ child: digest(ctx.childId), output: { target: 'architect', issue: 'Wrong path' } })
  assert.equal((await x.step()).run.stage, 'architect')
  x.host.delegate = original
  assert.equal((await x.step()).run.stage, 'design_review')
  assert.equal((await x.step()).run.stage, 'build')
  assert.equal((await x.step()).run.stage, 'check')
  assert.equal(x.store.latest().designs.length, 2)
})

for (const stage of ['build', 'repair']) {
  test(stage + ' escalation after the last design preserves the blocked round and assignments', async t => {
    const x = scenario(t, { check: async () => checked(1) })
    const delegate = x.host.delegate
    x.host.delegate = async ctx => {
      if (ctx.run.stage === stage) return { child: digest(ctx.childId), output: { target: 'architect', issue: 'Missing path' } }
      const result = await delegate(ctx)
      if (ctx.run.stage === 'design_review' && ctx.run.designs.length < 3) result.output.findings = ['Missing dependency']
      return result
    }
    await x.start()
    for (const expected of ['confirm_spec', 'architect', 'design_review', 'architect', 'design_review', 'architect',
      'design_review', 'build', ...(stage === 'repair' ? ['check', 'repair'] : [])]) {
      assert.equal((await x.step()).run.stage, expected)
    }
    assert.equal((await x.step()).run.reason, 'DESIGN_LIMIT')
    const run = x.store.latest()
    assert.equal(run.pending, null)
    assert.deepEqual(run.cursor, { iteration: 1, round: 1 })
    assert.equal(run.block.stage, stage)
    assert.deepEqual(run.block.jobs.map(j => j.task), [stage === 'build' ? 'T1' : null])
  })
}

for (const [label, output, reason] of [
  ['clean escalation', { target: 'architect', issue: 'Missing input' }, null],
  ['escalation after a write', { target: 'product', issue: 'Conflicting requirements' }, 'WRITE_MISMATCH'],
  ['invalid summary', { summary: '' }, 'BAD_RESULT'],
  ['unwritten summary', { summary: 'no edits' }, 'NO_CHANGE']
]) {
  test('serial dispatch stops before launching siblings on ' + label, async t => {
    const x = multi(t, 1)
    await x.start()
    await x.toBuild()
    await x.step()
    await x.step()
    const delegate = x.host.delegate
    const calls = []
    x.host.delegate = async ctx => {
      calls.push(ctx.task.id)
      if (ctx.task.id !== 'left') return delegate(ctx)
      if (reason === 'WRITE_MISMATCH') await delegate(ctx)
      return { child: digest(ctx.childId), output }
    }
    const result = await x.step()
    assert.deepEqual(calls, ['left'])
    assert.equal(result.run.stage, reason ? 'blocked' : 'architect')
    assert.equal(result.run.reason, reason)
    assert.equal(result.run.rounds, 1)
    if (reason === 'WRITE_MISMATCH') assert.match(x.git('status', '--porcelain'), /left.js/)
  })
}

test('later iterations must re-prove earlier criteria, with a fresh check after repair', async t => {
  const x = multi(t)
  const delegate = x.host.delegate
  let reviewed = 0
  x.host.delegate = async ctx => {
    if (ctx.run.stage === 'repair') {
      assert.equal(ctx.run.candidates.at(-1).review.evidence[0].satisfied, false)
      assert.throws(() => ctx.view.allow('sum.js', true), { code: 'UNSAFE_PATH' })
      ctx.view.allow('api.js', true)
      x.write('api.js', 'restored')
      ctx.view.record('api.js', { path: join(x.root, 'api.js'), after: 'restored' })
      return { child: digest(ctx.childId), output: { summary: 'Restore API compatibility' } }
    }
    const result = await delegate(ctx)
    if (ctx.run.stage === 'review' && ctx.run.cursor.iteration === 2 && !reviewed++) {
      result.output.evidence[0].satisfied = false
    }
    return result
  }
  await x.start()
  await x.toBuild()
  for (const stage of ['check', 'build', 'check', 'review', 'build', 'check', 'review', 'repair', 'check', 'review', 'ready']) {
    assert.equal((await x.step()).run.stage, stage)
  }
  assert.deepEqual(x.evidence, [['A'], ['A', 'B'], ['A', 'B']])
  const run = x.store.latest()
  assert.equal(run.candidates.at(-1).repairs, 1)
  assert.equal(run.candidates.at(-1).review.fingerprint, run.fingerprint)
  assert.notEqual(run.candidates.at(-2).review.fingerprint, run.fingerprint)
  const finished = x.store.history().filter(e => e.kind === 'finished')
  assert.deepEqual(finished.filter(e => e.stage === 'build').map(e => [e.iteration, e.buildRound, e.taskCount, e.parallelism]),
    [[1, 1, 1, 1], [1, 2, 2, 2], [2, 1, 1, 1]])
  assert.deepEqual(finished.filter(e => e.stage === 'check').map(e => [e.iteration, e.buildRound]),
    [[1, 1], [1, 2], [2, 1], [2, 1]])
})

test('revising a confirmed requirement invalidates the design and preserves completed work', async t => {
  const x = multi(t)
  await x.start()
  await x.toBuild()
  await x.step()
  await x.step()
  const before = x.store.latest()
  const delegate = x.host.delegate
  x.host.delegate = async ctx => ({
    child: digest(ctx.childId), output: { target: 'product', issue: 'Confirm signed operands.' }
  })
  assert.equal((await x.step()).run.confirmed, false)
  x.host.delegate = delegate
  assert.equal((await x.step()).run.stage, 'confirm_spec')
  assert.equal((await x.step()).run.stage, 'architect')
  assert.equal((await x.step()).run.stage, 'design_review')
  const response = await x.step()
  assert.equal(response.run.stage, 'build')
  assert.equal(response.run.specVersion, 2)
  assert.equal(response.run.designVersion, 2)
  assert.equal(response.run.completed, 0)
  assert.deepEqual(x.store.latest().candidates, before.candidates)
})

test('the architect must keep host discovery tasks in the confirmed installation scope', () => {
  const proposal = structuredClone(design)
  const validate = request => validateDesign({ request }, proposal, plan, planReadPaths, p => permitted(p, true))
  proposal.tasks[0].objective = 'Install into repo/.codex/skills'
  assert.throws(() => validate('Add Codex skill installation'), { code: 'BAD_RESULT' })
  proposal.tasks[0].objective = 'Install under .agents/skills'
  assert.throws(() => validate('Add global-only Codex skill installation'), { code: 'BAD_RESULT' })
  validate('Add Codex skill installation')
})

test('an ignored output is rejected before design review or build', async t => {
  const x = scenario(t)
  const original = x.host.delegate
  x.host.delegate = async ctx => {
    const result = await original(ctx)
    if (ctx.run.stage === 'architect') result.output.tasks[0].writePaths.push('scratch/ignored.js')
    return result
  }
  await x.start()
  await x.step()
  await x.step()
  const result = await x.step()
  assert.equal(result.run.reason, 'BAD_RESULT')
  assert.equal(x.store.latest().designs.length, 0)
})
