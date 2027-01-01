import { limits, terminal } from '../contract.mjs'
import { ensure } from '../core/errors.mjs'
import { confirmationId } from '../core/delivery.mjs'
import { cumulative, designVerdict, nextCursor, sameRound, validateDesign, writable } from '../core/design.mjs'
import { validatePlanning, validChangeSummary, verdict } from '../core/rules.mjs'
import { permitted } from './workspace.mjs'

const valid = condition => ensure(condition, 'STORAGE')
const initial = { iteration: 1, round: 1 }

// Reconstruct the schedule from accepted records instead of trusting the
// stored cursor, repair count or the last review in isolation.
export function validateDelivery(run, isDigest) {
  valid(Array.isArray(run.specs) && Array.isArray(run.designs) && typeof run.testsFirst === 'boolean')
  const children = new Set()
  function distinct(child) {
    valid(isDigest(child) && !children.has(child))
    children.add(child)
  }
  for (const [i, spec] of run.specs.entries()) {
    distinct(spec.author)
    validatePlanning(run, { questions: [], ...spec.product }, new Set(spec.product.spec.facts.map(f => f.source)))
    if (spec.confirmation !== null) valid(spec.confirmation === confirmationId({ ...run, specs: run.specs.slice(0, i + 1) }))
  }
  const accepted = new Map()
  let prior = 0
  let count = 0
  for (const [index, design] of run.designs.entries()) {
    distinct(design.author)
    const { specVersion, review, plan, base } = design
    const spec = run.specs[specVersion - 1]
    valid(Number.isSafeInteger(specVersion) && specVersion >= prior && spec?.confirmation)
    valid(Number.isSafeInteger(base) && base >= 0 && base <= run.candidates.length)
    count = prior === specVersion ? count + 1 : 1
    valid(count <= 1 + limits.designRevisions)
    prior = specVersion
    validateDesign(run, plan, spec.product, new Set(design.sources), path => permitted(path, true))
    if (!review) {
      valid(index === run.designs.length - 1)
      continue
    }
    const { reviewer, verdict: decision, ...output } = review
    distinct(reviewer)
    valid(designVerdict(output) === decision)
    if (decision === 'pass') accepted.set(index + 1, design)
  }
  let previous
  let next
  let needsRepair = false
  for (const [i, candidate] of run.candidates.entries()) {
    const { designVersion, cursor, executions, repairs, parallelism, check, review } = candidate
    const design = accepted.get(designVersion)
    valid(design && designVersion >= (previous?.designVersion ?? 1))
    if (designVersion !== previous?.designVersion) {
      valid(design.base === i)
      next = initial
      needsRepair = false
    }
    valid(next && sameRound(cursor, next))
    valid(repairs === (needsRepair ? previous.repairs + 1 : 0) && repairs <= limits.repairs)
    const tasks = repairs ? [null] : design.plan.tasks.filter(t => sameRound(t, cursor))
    valid(Array.isArray(executions) && executions.length === tasks.length && executions[0].child === candidate.writer &&
      Number.isSafeInteger(parallelism) && parallelism > 0 && parallelism <= tasks.length)
    const changes = new Map(previous?.files.map(f => [f.path, f.digest]))
    for (const file of candidate.files) {
      if (changes.get(file.path) === file.digest) changes.delete(file.path)
      else changes.set(file.path, file.digest)
    }
    for (const [j, entry] of executions.entries()) {
      distinct(entry.child)
      const task = tasks[j]
      const allowed = writable({ designs: [design], cursor }, task)
      valid(entry.task === (task?.id ?? null) && validChangeSummary({ summary: entry.summary }) &&
        entry.paths.length && entry.paths.every(path => allowed.includes(path) && changes.delete(path)))
      if (task && run.testsFirst) valid(task.testPaths.some(p => entry.paths.includes(p) && candidate.files.some(f => f.path === p)))
    }
    valid(!changes.size)
    const after = nextCursor(design.plan, cursor)
    const boundary = after?.iteration !== cursor.iteration
    if (review) {
      distinct(review.reviewer)
      const expected = cumulative(run.specs[design.specVersion - 1].product, design.plan, cursor.iteration)
      valid(boundary && verdict(expected, { evidence: review.evidence, findings: review.findings }) === review.verdict)
    }
    needsRepair = check?.exitCode > 0 || review?.verdict === 'changes'
    if (!needsRepair && check && (!boundary || review)) next = after
    else if (!needsRepair) valid(i === run.candidates.length - 1)
    previous = candidate
  }
  const stage = run.stage === 'blocked' ? run.block.stage : run.stage
  if (stage === 'closed') return
  if (stage === 'confirm_spec') valid(run.specs.at(-1)?.confirmation === null)
  if (['architect', 'design_review', 'build', 'repair', 'review', 'check', 'ready'].includes(stage)) {
    valid(run.specs.at(-1)?.confirmation)
  }
  if (run.stage === 'design_review') valid(prior === run.specs.length && run.designs.at(-1)?.review === null)
  if (['build', 'repair', 'review', 'check', 'ready'].includes(stage)) {
    const design = accepted.get(run.designs.length)
    valid(design && prior === run.specs.length)
    if (stage === 'build') {
      if (previous?.designVersion !== run.designs.length) valid(design.base === run.candidates.length && sameRound(run.cursor, initial))
      else valid(previous.check?.exitCode === 0 && !needsRepair && next && sameRound(run.cursor, next) &&
        (next.iteration === previous.cursor.iteration || previous.review?.verdict === 'pass'))
    } else {
      valid(previous?.designVersion === run.designs.length && sameRound(run.cursor, previous.cursor))
      if (stage === 'ready') valid(!next && previous.review?.verdict === 'pass')
      if (stage === 'repair') valid(needsRepair)
    }
  }
  if (run.pending) {
    valid(!terminal(stage) && !['clarify', 'confirm_spec'].includes(stage))
    if (['build', 'repair'].includes(stage)) {
      const jobs = run.pending.jobs
      const tasks = stage === 'repair' ? [null] : run.designs.at(-1).plan.tasks.filter(t => sameRound(t, run.cursor))
      valid(jobs.length === tasks.length && jobs[0].child === run.pending.child)
      jobs.forEach((job, i) => {
        distinct(job.child)
        valid(job.task === (tasks[i]?.id ?? null))
      })
    } else if (stage !== 'check') distinct(run.pending.child)
  }
}
