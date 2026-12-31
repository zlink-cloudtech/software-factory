import { limits, roles, tools } from '../contract.mjs'
import { FactoryError, ensure } from './errors.mjs'

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const bounded = (v, max) => typeof v === 'string' && v.trim().length > 0 &&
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
    else ensure(bounded(value, key === 'request' || key === 'answer' ? 4000 : 512))
  }
}

export function validatePlan(plan) {
  const { tasks, criteria } = plan
  ensure(strings(tasks, 24) && tasks.length && Array.isArray(criteria) && criteria.length > 0 &&
    criteria.length <= 24 && criteria.every(c => exact(c, ['id', 'text']) && typeof c.id === 'string' &&
    idPattern.test(c.id) && bounded(c.text, 1000)), 'BAD_RESULT')
  ensure(new Set(criteria.map(c => c.id)).size === criteria.length, 'BAD_RESULT')
}

export function validChangeSummary(output) {
  return exact(output, ['summary']) && bounded(output.summary, limits.summaryUnits)
}

function planned(run, output) {
  ensure(exact(output, ['question', 'tasks', 'criteria']), 'BAD_RESULT')
  const { question, tasks, criteria } = output
  if (question !== '') {
    ensure(bounded(question, 1000) && Array.isArray(tasks) && !tasks.length &&
      Array.isArray(criteria) && !criteria.length, 'BAD_RESULT')
    ensure(run.clarifications.length < limits.questions, 'CLARIFY_LIMIT')
    return { ...run, stage: 'clarify', question }
  }
  validatePlan(output)
  return { ...run, stage: 'build', plan: { tasks, criteria } }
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

export function prepareStep(run, answer) {
  ensure(!run.pending, 'INTERRUPTED')
  ensure(run.stage !== 'blocked', 'BLOCKED')
  ensure((run.stage === 'clarify') === (answer !== undefined))
  if (run.stage !== 'clarify') return run
  return {
    ...run, stage: 'plan', question: null,
    clarifications: [...run.clarifications, { question: run.question, answer }]
  }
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
    const candidate = {
      round: run.candidates.length + 1, writer: child, summary: result.output.summary,
      fingerprint, files, check: null, review: null
    }
    return { ...run, stage: 'check', fingerprint, candidates: [...run.candidates, candidate] }
  }
  ensure(run.fingerprint === fingerprint, 'DRIFT')
  if (stage === 'plan') return planned(run, result.output)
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
