import { limits, roles, specFields, tools } from '../contract.mjs'
import { FactoryError, ensure } from './errors.mjs'
import { referencesFor, usesOutOfScopeCodexProjectPath } from './references.mjs'

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const bounded = (v, max) => typeof v === 'string' && v.isWellFormed() && v.trim().length > 0 &&
  v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v)
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key))
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/
const strings = (xs, max) => Array.isArray(xs) && xs.length <= max && xs.every(x => bounded(x, 1000))

export function validateInput(name, input) {
  ensure(Object.hasOwn(tools, name) && object(input))
  const schema = tools[name][1]
  ensure(schema.required.every(key => Object.hasOwn(input, key)))
  for (const [key, value] of Object.entries(input)) {
    ensure(Object.hasOwn(schema.properties, key))
    if (key === 'revision') ensure(Number.isSafeInteger(value) && value > 0)
    else if (key === 'offset') ensure(Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000)
    else if (key === 'id') ensure(typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value))
    else ensure(bounded(value, key === 'request' ? 4000 : 512))
  }
}

export function validateStoredPlan(plan) {
  if (plan.spec) return validatePlan(plan)
  const { tasks, criteria } = plan
  ensure(strings(tasks, 24) && tasks.length && Array.isArray(criteria) && criteria.length > 0 &&
    criteria.length <= 24 && criteria.every(c => exact(c, ['id', 'text']) && typeof c.id === 'string' &&
    idPattern.test(c.id) && bounded(c.text, 1000)), 'BAD_RESULT')
  ensure(new Set(criteria.map(c => c.id)).size === criteria.length, 'BAD_RESULT')
}

function testPath(path) {
  return bounded(path, 512) && !/[\\:\u0000-\u001f]/u.test(path) &&
    path.split('/').every(part => part && !part.startsWith('.')) &&
    /(?:^|\/)(?:tests?|__tests__)\/|(?:\.test|\.spec|_test)\.[a-z0-9]+$|(?:^|\/)test_[^/]+\.[a-z0-9]+$/i.test(path)
}

function validateSections({ spec, criteria, testPaths }, final) {
  ensure(exact(spec, ['goal', 'scope', 'nonGoals', 'facts', 'assumptions', 'hostChecks']) &&
    bounded(spec.goal, 500) && strings(spec.scope, 8) && (!final || spec.scope.length > 0) &&
    strings(spec.nonGoals, 8) && (!final || spec.nonGoals.length > 0) &&
    strings(spec.assumptions, 8) && Array.isArray(spec.facts) && (!final || spec.facts.length > 0) && spec.facts.length <= 12 &&
    spec.facts.every(f => exact(f, ['source', 'text']) && bounded(f.source, 512) && bounded(f.text, 500)) &&
    Array.isArray(spec.hostChecks) && spec.hostChecks.length <= 8 && spec.hostChecks.every(check =>
      exact(check, ['reference', 'path', 'criterion']) && bounded(check.reference, 80) &&
      bounded(check.path, 512) && bounded(check.criterion, 48)) &&
    new Set(spec.hostChecks.map(check => check.reference)).size === spec.hostChecks.length, 'BAD_RESULT')
  ensure(Array.isArray(criteria) && criteria.length <= 24 && (!final || criteria.length > 0) &&
    criteria.every(c => exact(c, ['id', 'text', 'verify']) && typeof c.id === 'string' &&
      idPattern.test(c.id) && bounded(c.text, 600) && bounded(c.verify, 400)) &&
    new Set(criteria.map(c => c.id)).size === criteria.length, 'BAD_RESULT')
  ensure(Array.isArray(testPaths) && testPaths.length <= limits.maxFiles && testPaths.every(testPath) &&
    new Set(testPaths).size === testPaths.length, 'BAD_RESULT')
}

function validatePlan(plan) {
  validateSections(plan, true)
  const remaining = new Set(plan.criteria.map(c => c.id))
  const known = new Set(remaining)
  ensure(Array.isArray(plan.tasks) && plan.tasks.length > 0 && plan.tasks.length <= 24 &&
    plan.tasks.every(t => exact(t, ['text', 'criteria']) && bounded(t.text, 600) &&
      Array.isArray(t.criteria) && t.criteria.length > 0 && t.criteria.length <= known.size &&
      new Set(t.criteria).size === t.criteria.length && t.criteria.every(id => known.has(id))), 'BAD_RESULT')
  for (const task of plan.tasks) for (const id of task.criteria) remaining.delete(id)
  ensure(remaining.size === 0 && plan.spec.hostChecks.every(check => known.has(check.criterion)), 'BAD_RESULT')
}

export function validateQuestion(q) {
  ensure(exact(q, ['field', 'header', 'text', 'options']) && specFields.includes(q.field) &&
    bounded(q.header, 40) && bounded(q.text, 400) && Array.isArray(q.options) && q.options.length <= 4 &&
    q.options.every(option => exact(option, ['label', 'reason']) && bounded(option.label, 80) &&
      bounded(option.reason, 240)) && new Set(q.options.map(option => option.label.trim())).size === q.options.length,
  'BAD_RESULT')
  ensure(new Set(questionOptions(q).map(option => option.label)).size === q.options.length, 'BAD_RESULT')
}

export function questionOptions(question) {
  return question.options.map(({ label, reason }, index) => ({
    label: index === 0 ? label + ' (Recommended)' : label, description: reason
  }))
}

export function validatePlanning(run, output, readPaths) {
  ensure(exact(output, ['questions', 'spec', 'tasks', 'criteria', 'testPaths']) &&
    Array.isArray(output.questions) && output.questions.length <= 1, 'BAD_RESULT')
  const { questions, ...plan } = output
  if (questions.length) {
    validateSections(plan, false)
    validateQuestion(questions[0])
    ensure(Array.isArray(plan.tasks) && plan.tasks.length === 0, 'BAD_RESULT')
    ensure(!run.clarifications.some(({ question }) => question?.field === questions[0].field), 'CLARIFY_LIMIT')
    ensure(run.clarifications.length < limits.questions, 'CLARIFY_LIMIT')
  } else {
    validatePlan(plan)
    ensure(!run.testsFirst || plan.testPaths.length > 0, 'BAD_RESULT')
  }
  // A cited path must have a successful read in this planning session, or
  // the exact fact must have been carried forward from the approved draft.
  const references = referencesFor(run.request)
  for (const fact of plan.spec.facts) {
    ensure(references.some(ref => ref.id === fact.source && ref.text === fact.text) ||
      readPaths?.has(fact.source) ||
      run.draft?.spec.facts.some(prior => prior.source === fact.source && prior.text === fact.text), 'BAD_RESULT')
  }
  if (!questions.length) {
    ensure(references.every(ref => plan.spec.facts.some(fact => fact.source === ref.id) &&
      plan.spec.hostChecks.some(check => check.reference === ref.id)), 'BAD_RESULT')
    for (const check of plan.spec.hostChecks) {
      const ref = references.find(ref => ref.id === check.reference)
      const criterion = plan.criteria.find(c => c.id === check.criterion)
      ensure(ref && check.path === ref.discoveryPath && criterion?.verify === ref.discoveryMethod, 'BAD_RESULT')
    }
    const codex = references.find(ref => ref.id === 'official:codex-skills')
    if (codex) {
      const operativeText = [plan.spec.goal, ...plan.spec.scope, ...plan.tasks.map(task => task.text),
        ...plan.criteria.flatMap(criterion => [criterion.text, criterion.verify])]
      ensure(!operativeText.some(text => usesOutOfScopeCodexProjectPath(codex, text)), 'BAD_RESULT')
    }
  }
  ensure(JSON.stringify(output).length <= 6400, 'BAD_RESULT')
  return plan
}

export function validChangeSummary(output) {
  return exact(output, ['summary']) && bounded(output.summary, limits.summaryUnits)
}

function planned(run, result) {
  const plan = validatePlanning(run, result.output, result.readPaths)
  const [question] = result.output.questions
  const next = result.planningSkill ? { ...run, planningSkill: result.planningSkill } : run
  if (question) return { ...next, stage: 'clarify', question, draft: plan }
  return { ...next, stage: 'build', plan, draft: null }
}

export function verdict(plan, response) {
  ensure(exact(response, ['evidence', 'findings']) && strings(response.findings, 24), 'BAD_RESULT')
  const expected = new Set(plan.criteria.map(c => c.id))
  ensure(Array.isArray(response.evidence) && response.evidence.length === expected.size, 'REVIEW_INCOMPLETE')
  for (const row of response.evidence) {
    ensure(exact(row, ['id', 'satisfied', 'reason']) && typeof row.satisfied === 'boolean' &&
      bounded(row.reason, 1000), 'BAD_RESULT')
    ensure(expected.delete(row.id), 'REVIEW_INCOMPLETE')
  }
  return response.findings.length || response.evidence.some(row => !row.satisfied) ? 'changes' : 'pass'
}

export function blocked(run, reason) {
  return { ...run, stage: 'blocked', pending: null, block: { reason, stage: run.stage } }
}

export const recoverable = new Set(['INTERRUPTED', 'TIMEOUT', 'CANCELLED', 'HOST_FAILURE', 'SANDBOX', 'CAPABILITY_MISSING'])

export function prepareStep(run) {
  ensure(!run.pending, 'INTERRUPTED')
  ensure(run.stage !== 'blocked', 'BLOCKED')
  ensure(!['build', 'repair', 'check', 'review'].includes(run.stage) || run.plan?.spec, 'SPEC_REQUIRED')
  return run
}

export function clarificationAnswer(id, options, result) {
  const answers = result?.answers
  ensure(Array.isArray(answers) && answers.length === 1, 'CLARIFY_UNANSWERED')
  const item = answers[0]
  ensure(item?.id === id && Array.isArray(item.selected), 'CLARIFY_UNANSWERED')
  if (item.selected.length === 0 && bounded(item.custom, 4000)) return item.custom
  ensure(item.selected.length === 1 && item.custom === undefined &&
    options.some(option => option.label === item.selected[0]), 'CLARIFY_UNANSWERED')
  return item.selected[0]
}

function retryOrStop(run) {
  return run.candidates.length <= limits.repairs
    ? { ...run, stage: 'repair' }
    : blocked(run, 'REPAIR_LIMIT')
}

// The probe, the project check and the final gate require the same proof.
// Missing booleans cannot establish that the command finished normally.
export function validateCheck(result) {
  const facts = result?.sandbox
  ensure(result?.timedOut !== true, 'TIMEOUT')
  ensure(result?.aborted !== true, 'CANCELLED')
  ensure(result?.timedOut === false && result.aborted === false &&
    facts?.mode === 'workspace-write' && facts.enforcement === 'full' && facts.denied === false &&
    (!('runnerFailed' in facts) || facts.runnerFailed === false), 'SANDBOX')
  ensure(result.signal === null && Number.isSafeInteger(result.exitCode) && result.exitCode >= 0, 'HOST_FAILURE')
}

// Decisions consume facts supplied by the host and the workspace independently.
// Nothing a role says about passing a test changes an exit code or fingerprint.
export function decide(input, result, snapshot, durationMs) {
  const { stage, plan, pending } = input
  const run = { ...input, pending: null }
  const { fingerprint, files } = snapshot
  const child = pending.child
  const prior = run.candidates.at(-1)
  if (Object.hasOwn(roles, stage)) ensure(child && child === result.child, 'BAD_RESULT')
  if (stage === 'build' || stage === 'repair') {
    ensure(validChangeSummary(result.output), 'BAD_RESULT')
    ensure(files.length && fingerprint !== run.fingerprint, 'NO_CHANGE')
    if (stage === 'build' && run.testsFirst) {
      ensure(files.some(file => plan.testPaths.includes(file.path)), 'TESTS_FIRST')
    }
    const candidate = {
      round: run.candidates.length + 1, writer: child, summary: result.output.summary,
      fingerprint, files, check: null, review: null
    }
    return { ...run, stage: 'check', fingerprint, candidates: [...run.candidates, candidate] }
  }
  ensure(run.fingerprint === fingerprint, 'DRIFT')
  if (stage === 'plan') return planned(run, result)
  ensure(prior && prior.fingerprint === fingerprint, 'DRIFT')
  const candidate = { ...prior }
  run.candidates = [...run.candidates.slice(0, -1), candidate]
  if (stage === 'check') {
    validateCheck(result)
    const { exitCode } = result
    candidate.check = { command: run.command, fingerprint, exitCode, durationMs, hints: result.hints ?? [] }
    return exitCode === 0 ? { ...run, stage: 'review' } : retryOrStop(run)
  }
  if (stage === 'review') {
    ensure(prior.check?.fingerprint === fingerprint && prior.check.exitCode === 0, 'BAD_RESULT')
    ensure(run.candidates.every(c => c.writer !== child && c.review?.reviewer !== child), 'BAD_RESULT')
    ensure(files.every(file => result.inspected?.has(file.path)), 'REVIEW_INCOMPLETE')
    const decision = verdict(plan, result.output)
    candidate.review = { reviewer: child, fingerprint, ...result.output, verdict: decision }
    return decision === 'pass' ? { ...run, stage: 'ready' } : retryOrStop(run)
  }
  throw new FactoryError('BAD_RESULT')
}
