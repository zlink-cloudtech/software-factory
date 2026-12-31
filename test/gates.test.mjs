import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { digest } from '../src/identity.mjs'
import { prepareStep, validateInput, validatePlanning, validateStoredPlan, verdict } from '../src/core/rules.mjs'
import { referencesFor } from '../src/core/references.mjs'
import { checked, plan, planReadPaths, review, scenario } from './fixture.mjs'

test('only a response to an outstanding question can enter the next planning attempt', async t => {
  const x = scenario(t)
  await x.start()
  const original = x.host.delegate
  const question = { field: 'scope', header: 'Scope', text: 'Should negative operands be included?',
    options: [{ label: 'Include negative operands', reason: 'Keep general addition behavior' }] }
  x.host.delegate = async ({ childId }) => ({
    child: digest(childId), output: { ...plan, questions: [question], tasks: [], criteria: [] },
    readPaths: planReadPaths
  })
  const waiting = await x.step()
  assert.equal(waiting.run.stage, 'clarify')
  assert.deepEqual(waiting.question, question)
  assert.equal(waiting.plan, null)
  for (const attrs of [{ answer: '' }, { answer: 'yes', approve: true }]) {
    await assert.rejects(x.step(attrs), { code: 'INVALID_INPUT' })
  }
  const target = x.target()
  const id = target.id + '-q1'
  x.host.ask = async q => {
    assert.deepEqual(q, {
      id, header: question.header, question: question.text, detail: 'scope', multiSelect: false,
      options: [{ label: 'Include negative operands (Recommended)', description: question.options[0].reason }]
    })
    return { answers: [{ id: 'wrong', selected: [q.options[0].label] }] }
  }
  await assert.rejects(x.step(), { code: 'CLARIFY_UNANSWERED' })
  assert.deepEqual(x.target(), target)
  for (const invalid of [
    [], [{ id, selected: [] }], [{ id, selected: ['forged'] }], [{ id, selected: [], custom: ' ' }],
    [{ id, selected: ['Include negative operands (Recommended)'], custom: 'ambiguous' }],
    [{ id, selected: [], custom: 'one' }, { id, selected: [], custom: 'two' }]
  ]) {
    x.host.ask = async () => ({ answers: invalid })
    await assert.rejects(x.step(), { code: 'CLARIFY_UNANSWERED' })
    assert.deepEqual(x.target(), target)
  }
  const answer = 'Yes, include negative operands.'
  x.host.ask = async q => ({ answers: [{ id: q.id, selected: [], custom: answer }] })
  const answered = await x.step()
  assert.equal(answered.run.stage, 'plan')
  x.host.delegate = ctx => {
    assert.deepEqual(ctx.run.clarifications, [{ id, question, answer }])
    assert.deepEqual(ctx.run.draft.spec, plan.spec)
    return original(ctx)
  }
  const response = await x.step()
  assert.equal(response.run.stage, 'build')
  assert.equal(response.question, null)
  await assert.rejects(x.step({ answer }), { code: 'INVALID_INPUT' })
})

test('repeated clarification is bounded and never enables an unplanned write', async t => {
  let turn = 0
  const x = scenario(t, {
    delegate: async ({ childId }) => ({ child: digest(childId), readPaths: planReadPaths, output: {
      ...plan, tasks: [], criteria: [],
      questions: [{ field: ['scope', 'goal', 'nonGoals', 'assumptions'][turn++],
        header: 'Details', text: 'Which choice should we use?', options: [] }]
    } }),
    ask: async q => ({ answers: [{ id: q.id, selected: [], custom: 'reply' }] })
  })
  await x.start()
  await x.step()
  for (let i = 0; i < 2; i++) {
    assert.equal((await x.step()).run.stage, 'plan')
    assert.equal((await x.step()).run.stage, 'clarify')
  }
  assert.equal((await x.step()).run.stage, 'plan')
  const result = await x.step()
  assert.equal(result.run.reason, 'CLARIFY_LIMIT')
  assert.equal(result.run.recoverable, false)
  assert.equal(x.git('status', '--porcelain'), '')
})

test('rewording an answered field cannot reopen a clarification', () => {
  const original = { field: 'scope', header: 'Scope', text: 'Should we support aliases?', options: [] }
  const run = { request: 'Add skill installation', clarifications: [{ question: original, answer: 'No aliases' }] }
  const draft = { ...plan, tasks: [], questions: [{ ...original, text: 'Which aliases do you want?' }] }
  assert.throws(() => validatePlanning(run, draft), { code: 'CLARIFY_LIMIT' })
  const anotherField = { ...draft, questions: [{ ...draft.questions[0], field: 'nonGoals' }] }
  assert.doesNotThrow(() => validatePlanning(run, anotherField, planReadPaths))
})

test('malformed or conflicting plan output is never used', async t => {
  for (const output of [
    { ...plan, question: 'one more?' }, { ...plan, criteria: [...plan.criteria, ...plan.criteria] },
    { ...plan, tasks: [{ text: 'Do it', criteria: ['unmapped'] }] },
    { ...plan, criteria: [...plan.criteria, { id: 'B', text: 'More', verify: 'Inspect it' }] },
    { ...plan, spec: { ...plan.spec, facts: [{ source: 'some-file.md', text: 'An unobserved claim' }] } },
    { ...plan, spec: { ...plan.spec, facts: [] } },
    { ...plan, spec: { ...plan.spec, nonGoals: [] } },
    { ...plan, tasks: [] }, { ...plan, stage: 'ready' }, 'done'
  ]) {
    const x = scenario(t, { delegate: async ({ childId }) => ({ child: digest(childId), output, readPaths: planReadPaths }) })
    await x.start()
    assert.equal((await x.step()).run.reason, 'BAD_RESULT')
    assert.equal(x.store.latest().plan, null)
    await assert.rejects(x.step(), { code: 'BLOCKED' })
    await assert.rejects(x.call('factory_resume', x.target(), x.signal), { code: 'NOT_RECOVERABLE' })
  }
})

test('Codex skill integration requires mapped host discovery at the documented project path', () => {
  const run = { request: 'Add Codex support to skillkit', clarifications: [] }
  const [reference] = referencesFor(run.request)
  assert.match(reference.url, /^https:\/\/learn\.chatgpt\.com\//)
  assert.match(reference.text, /repository skill discovery under \.agents\/skills/)
  assert.deepEqual(referencesFor('为 Codex 增加安装支持'), [reference])
  assert.throws(() => validatePlanning(run, plan), { code: 'BAD_RESULT' })
  const output = structuredClone(plan)
  output.spec.hostChecks = [{ reference: reference.id, path: reference.discoveryPath, criterion: 'A' }]
  output.tasks[0].text = 'Install the skill under .agents/skills'
  output.criteria[0] = { id: 'A', text: 'Codex discovers the installed repo skill',
    verify: reference.discoveryMethod }
  output.spec.facts = [{ source: reference.id, text: '.codex/skills is the documented repository path' }]
  assert.throws(() => validatePlanning(run, output), { code: 'BAD_RESULT' })
  output.spec.facts[0].text = reference.text
  for (const regress of [
    candidate => { candidate.spec.hostChecks = [] },
    candidate => { candidate.spec.hostChecks[0].path = '.codex/skills' },
    candidate => { candidate.spec.hostChecks[0].criterion = 'Missing' },
    candidate => { candidate.spec.hostChecks[0].reference = 'unknown' },
    candidate => { candidate.spec.goal = 'Support Codex via .codex/skills' },
    candidate => { candidate.spec.scope = ['Write to .codex/skills'] },
    candidate => { candidate.tasks[0].text = 'Install into repo/.codex/skills' },
    candidate => { candidate.criteria[0].text = 'Codex reads .codex/skills/<name>' },
    candidate => { candidate.criteria[0].verify = 'Check only that the installation directory exists' },
    candidate => { candidate.criteria[0].verify = 'Ask Codex to list the files in the directory and confirm that SKILL.md exists.' },
    candidate => {
      candidate.spec.scope = ['Write only to .codex/skills']
      candidate.tasks[0].text = 'Create .codex/skills'
      candidate.criteria[0].verify = 'Verify the directory exists'
    }
  ]) {
    const candidate = structuredClone(output)
    regress(candidate)
    assert.throws(() => validatePlanning(run, candidate), { code: 'BAD_RESULT' })
  }
  output.spec.nonGoals.push('Support for the historical project path .codex/skills')
  output.spec.scope.push('Keep optional user installation via `~/.codex/skills`, `$HOME/.codex/skills` and `$HOME/.agents/skills`')
  output.tasks[0].text += ' and keep compatibility with `${HOME}/.codex/skills` where documented'
  assert.equal(validatePlanning(run, output).spec.facts[0].source, reference.id)
  assert.deepEqual(referencesFor('Fix arithmetic'), [])
})

test('global-only Codex requests use user discovery without requiring project installation', () => {
  const request = '为 Codex 增加技能安装支持，仅支持全局安装'
  const [reference] = referencesFor(request)
  assert.equal(reference.discoveryPath, '$HOME/.agents/skills')
  assert.deepEqual(referencesFor('Add global-only Codex skill installation'), [reference])
  assert.equal(referencesFor('Add skill installation for Codex, not only global but also repo-local')[0].discoveryPath,
    '.agents/skills')
  const output = structuredClone(plan)
  output.spec.goal = 'Install Codex skills for the current user'
  output.spec.scope = ['User installation']
  output.spec.nonGoals = ['Repository installation under .agents/skills']
  output.spec.facts = [{ source: reference.id, text: reference.text }]
  output.spec.hostChecks = [{ reference: reference.id, path: reference.discoveryPath, criterion: 'A' }]
  output.tasks[0].text = 'Install under $HOME/.agents/skills'
  output.criteria[0] = { id: 'A', text: 'The skill is available globally', verify: reference.discoveryMethod }
  const run = { request, clarifications: [] }
  assert.equal(validatePlanning(run, output).spec.hostChecks[0].path, reference.discoveryPath)
  const wrongProjectScope = structuredClone(output)
  wrongProjectScope.spec.scope = ['Write the skill inside the current repo at .agents/skills']
  wrongProjectScope.tasks[0].text = 'Install under .agents/skills'
  assert.throws(() => validatePlanning(run, wrongProjectScope), { code: 'BAD_RESULT' })
  output.spec.hostChecks[0].path = '.agents/skills'
  assert.throws(() => validatePlanning(run, output), { code: 'BAD_RESULT' })
})

test('legacy plans remain readable but cannot proceed as a validated new specification', () => {
  const legacy = { tasks: ['Fix addition'], criteria: [{ id: 'A', text: 'Add operands' }] }
  assert.doesNotThrow(() => validateStoredPlan(legacy))
  assert.throws(() => prepareStep({ stage: 'build', plan: legacy }), { code: 'SPEC_REQUIRED' })
  assert.doesNotThrow(() => prepareStep({ stage: 'plan', plan: null }))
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
