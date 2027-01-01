import { designChecks, limits, outputs } from '../contract.mjs'
import { ensure } from './errors.mjs'
import { bounded, exact, idPattern, strings, testPath, verdict } from './rules.mjs'
import { referencesFor, usesOutOfScopeCodexProjectPath } from './references.mjs'

export const productOf = run => run.specs?.at(-1)?.product
export const designOf = run => run.designs?.at(-1)?.plan
export const sameRound = (a, b) => a.iteration === b.iteration && a.round === b.round
export const roundTasks = run => designOf(run).tasks.filter(task => sameRound(task, run.cursor))
const earlier = (a, b) => a.iteration < b.iteration || a.iteration === b.iteration && a.round < b.round
const unique = xs => new Set(xs).size === xs.length
const nonempty = (xs, max) => strings(xs, max) && xs.length && unique(xs)
const fields = key => Object.keys(outputs.architect.properties[key].items.properties)
const valid = condition => ensure(condition, 'BAD_RESULT')
const canonical = path => path.normalize('NFD').toLowerCase()

export function escalation(output) {
  return exact(output, ['target', 'issue']) && ['product', 'architect'].includes(output.target) &&
    bounded(output.issue, 1000)
}

// Explicit one-based rounds are a topological ordering. Edges may only go
// backwards in it, so a valid plan cannot contain cycles or same-wave reads.
export function validateDesign(run, plan, product, reads, canWrite) {
  valid(exact(plan, ['impacts', 'solution', 'iterations', 'tasks']) && JSON.stringify(plan).length <= 32000)
  const { impacts, solution, iterations, tasks } = plan
  valid(bounded(solution, 4000) && Array.isArray(impacts) && impacts.length && impacts.length <= 32)
  for (const impact of impacts) {
    valid(exact(impact, fields('impacts')) && ['subsystem', 'service', 'module'].includes(impact.level) &&
      Object.values(impact).every(value => bounded(value, 1000)) && reads.has(impact.source))
  }
  valid(Array.isArray(tasks) && tasks.length && tasks.length <= 24 &&
    Array.isArray(iterations) && iterations.length && iterations.length <= tasks.length)
  const due = new Map()
  for (const [i, iteration] of iterations.entries()) {
    valid(exact(iteration, fields('iterations')) && bounded(iteration.goal, 600) &&
      bounded(iteration.completion, 600) && nonempty(iteration.criteria, 24))
    for (const id of iteration.criteria) {
      valid(!due.has(id))
      due.set(id, i + 1)
    }
  }
  valid(due.size === product.criteria.length && product.criteria.every(c => due.has(c.id)))
  const ids = new Map()
  const paths = new Set()
  const codex = referencesFor(run.request).find(r => r.id === 'official:codex-skills')
  for (const task of tasks) {
    valid(exact(task, fields('tasks')) && bounded(task.id, 48) && idPattern.test(task.id) && !ids.has(task.id) &&
      bounded(task.objective, 1000) && nonempty(task.deliverables, 8) && bounded(task.verification, 1000) &&
      Number.isSafeInteger(task.iteration) && task.iteration > 0 && task.iteration <= iterations.length &&
      Number.isSafeInteger(task.round) && task.round > 0 && task.round <= tasks.length &&
      nonempty(task.criteria, 24) && task.criteria.every(id => due.has(id)) &&
      strings(task.dependsOn, tasks.length) && unique(task.dependsOn) &&
      nonempty(task.writePaths, limits.maxFiles) && unique(task.writePaths.map(canonical)) &&
      strings(task.testPaths, limits.maxFiles) && unique(task.testPaths) &&
      task.testPaths.every(path => testPath(path) && task.writePaths.includes(path)) &&
      (!run.testsFirst || task.testPaths.length))
    for (const path of task.writePaths) {
      valid(bounded(path, 512) && !/[*?\[\]]/.test(path) && canWrite(path))
      paths.add(path)
    }
    if (codex) valid(![solution, task.objective, ...task.deliverables, ...task.writePaths, task.verification]
      .some(text => usesOutOfScopeCodexProjectPath(codex, text)))
    ids.set(task.id, task)
  }
  valid(paths.size <= limits.maxFiles)
  for (const [id, iteration] of due) {
    valid(tasks.some(t => t.iteration === iteration && t.criteria.includes(id)))
  }
  for (const task of tasks) {
    valid(task.dependsOn.every(id => ids.has(id) && earlier(ids.get(id), task)))
    valid(task.round === 1 || tasks.some(t => t.iteration === task.iteration && t.round === task.round - 1))
    for (const other of tasks) {
      if (other === task || !sameRound(task, other)) continue
      const shared = new Set(other.writePaths.map(canonical))
      valid(!task.writePaths.some(path => shared.has(canonical(path))))
    }
  }
  // File/parent collisions are impossible to realize in this worktree.
  const all = new Set([...paths].map(canonical))
  valid(all.size === paths.size)
  for (const path of all) {
    const parts = path.split('/')
    while (parts.length > 1) {
      parts.pop()
      valid(!all.has(parts.join('/')))
    }
  }
}

export const designCriteria = { criteria: designChecks.map(id => ({ id })) }

export function designVerdict(output) {
  valid(exact(output, ['evidence', 'findings', 'productIssues']) && strings(output.productIssues, 8))
  const { evidence, findings, productIssues } = output
  const result = verdict(designCriteria, { evidence, findings })
  return productIssues.length ? 'product' : result
}

export function cumulative(product, plan, iteration) {
  const ids = new Set(plan.iterations.slice(0, iteration).flatMap(item => item.criteria))
  return { ...product, criteria: product.criteria.filter(c => ids.has(c.id)) }
}

export function nextCursor(plan, cursor) {
  const next = { iteration: cursor.iteration, round: cursor.round + 1 }
  if (plan.tasks.some(task => sameRound(task, next))) return next
  if (cursor.iteration < plan.iterations.length) return { iteration: cursor.iteration + 1, round: 1 }
  return null
}

export function writable(run, task) {
  if (task) return task.writePaths
  return [...new Set(designOf(run).tasks.filter(t => earlier(t, run.cursor) || sameRound(t, run.cursor))
    .flatMap(t => t.writePaths))]
}
