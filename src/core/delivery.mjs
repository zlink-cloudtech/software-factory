import { limits } from '../contract.mjs'
import { digest } from '../identity.mjs'
import { ensure } from './errors.mjs'
import { blocked, validChangeSummary, validateCheck, validatePlanning, verdict } from './rules.mjs'
import { cumulative, designOf, designVerdict, escalation, nextCursor, productOf, validateDesign } from './design.mjs'

export function confirmationId(run) {
  return run.id + '-spec-' + run.specs.length + '-' + digest(JSON.stringify(productOf(run))).slice(0, 16)
}

function returnForRevision(run, target, feedback) {
  const next = { ...run, pending: null, cursor: null, feedback, stage: target }
  if (target === 'product') return { ...next, draft: productOf(run), clarifications: [] }
  const revisions = run.designs.filter(d => d.specVersion === run.specs.length)
  if (revisions.length > limits.designRevisions) return blocked({ ...run, feedback }, 'DESIGN_LIMIT')
  return next
}

function specification(run, result) {
  const product = validatePlanning(run, result.output, result.readPaths)
  const [question] = result.output.questions
  if (result.planningSkill) run.planningSkill = result.planningSkill
  if (question) return { ...run, stage: 'clarify', question, draft: product }
  return { ...run, stage: 'confirm_spec', draft: null, feedback: null,
    specs: [...run.specs, { product, author: result.child, confirmation: null, clarifications: run.clarifications }] }
}

function designed(run, result, canWrite) {
  const { output: plan, readPaths } = result
  if (escalation(plan) && plan.target === 'product') return returnForRevision(run, 'product', plan.issue)
  validateDesign(run, plan, productOf(run), readPaths, canWrite)
  const design = { plan, author: result.child, specVersion: run.specs.length, review: null,
    sources: [...new Set(plan.impacts.map(i => i.source))], base: run.candidates.length }
  return { ...run, stage: 'design_review', feedback: null, designs: [...run.designs, design] }
}

function reviewedDesign(run, result) {
  const design = run.designs.at(-1)
  ensure(result.readPaths?.size && !design.plan.impacts.some(i => !result.readPaths.has(i.source)), 'REVIEW_INCOMPLETE')
  const decision = designVerdict(result.output)
  const review = { ...result.output, reviewer: result.child, verdict: decision }
  run.designs = [...run.designs.slice(0, -1), { ...design, review }]
  if (decision === 'product') return returnForRevision(run, 'product', review.productIssues)
  if (decision === 'changes') return returnForRevision(run, 'architect', review)
  return { ...run, stage: 'build', cursor: { iteration: 1, round: 1 } }
}

function changed(run, result, snapshot) {
  const { files, fingerprint } = snapshot
  const { executions, parallelism } = result
  ensure(executions.every(e => validChangeSummary(e.output) || escalation(e.output)), 'BAD_RESULT')
  const issue = executions.find(e => e.output.target === 'product') ?? executions.find(e => escalation(e.output))
  if (issue) {
    ensure(fingerprint === run.fingerprint && executions.every(e => !e.observed.size && !e.paths.length), 'WRITE_MISMATCH')
    return returnForRevision(run, issue.output.target, issue.output.issue)
  }
  ensure(files.length && fingerprint !== run.fingerprint && executions.every(e => e.paths.length), 'NO_CHANGE')
  const candidate = {
    round: run.candidates.length + 1, designVersion: run.designs.length, cursor: run.cursor, parallelism,
    repairs: run.stage === 'repair' ? run.candidates.at(-1).repairs + 1 : 0,
    executions: executions.map(({ task, child, paths, output }) => ({ task, child, paths, summary: output.summary })),
    writer: executions[0].child, summary: executions.map(e => e.output.summary).join('\n').slice(0, limits.summaryUnits),
    fingerprint, files, check: null, review: null
  }
  return { ...run, pending: null, stage: 'check', fingerprint, candidates: [...run.candidates, candidate] }
}

function retryOrStop(run) {
  return run.candidates.at(-1).repairs < limits.repairs ? { ...run, stage: 'repair' } : blocked(run, 'REPAIR_LIMIT')
}

export function decide(input, result, snapshot, durationMs, canWrite) {
  const { stage, pending } = input
  if (stage === 'build' || stage === 'repair') return changed(input, result, snapshot)
  const run = { ...input, pending: null }
  const { fingerprint, files } = snapshot
  ensure(run.fingerprint === fingerprint, 'DRIFT')
  if (stage !== 'check') ensure(pending.child && pending.child === result.child, 'BAD_RESULT')
  if (stage === 'product') return specification(run, result)
  if (stage === 'architect') return designed(run, result, canWrite)
  if (stage === 'design_review') return reviewedDesign(run, result)
  const prior = run.candidates.at(-1)
  ensure(prior && prior.fingerprint === fingerprint, 'DRIFT')
  const candidate = { ...prior }
  run.candidates = [...run.candidates.slice(0, -1), candidate]
  if (stage === 'check') {
    validateCheck(result)
    const { exitCode } = result
    candidate.check = { command: run.command, fingerprint, exitCode, durationMs, hints: result.hints ?? [] }
    if (exitCode !== 0) return retryOrStop(run)
    const next = nextCursor(designOf(run), run.cursor)
    if (next?.iteration === run.cursor.iteration) return { ...run, stage: 'build', cursor: next }
    return { ...run, stage: 'review' }
  }
  ensure(stage === 'review' && prior.check?.fingerprint === fingerprint && prior.check.exitCode === 0, 'BAD_RESULT')
  ensure(files.every(file => result.inspected?.has(file.path)), 'REVIEW_INCOMPLETE')
  const expected = cumulative(productOf(run), designOf(run), run.cursor.iteration)
  const decision = verdict(expected, result.output)
  candidate.review = { reviewer: result.child, fingerprint, ...result.output, verdict: decision }
  if (decision !== 'pass') return retryOrStop(run)
  const next = nextCursor(designOf(run), run.cursor)
  return next ? { ...run, stage: 'build', cursor: next } : { ...run, stage: 'ready' }
}
