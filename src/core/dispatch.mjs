import { randomUUID } from 'node:crypto'
import { digest } from '../identity.mjs'
import { roundTasks, writable } from './design.mjs'
import { abortIfNeeded, ensure } from './errors.mjs'
import { validChangeSummary } from './rules.mjs'

export function assignments(run) {
  const tasks = run.stage === 'build' ? roundTasks(run) : [null]
  return tasks.map(task => {
    const childId = randomUUID()
    return { childId, child: digest(childId), task, paths: writable(run, task) }
  })
}

// One snapshot and write ledger cover the whole round. Each child sees only
// its own writable files and inputs that are stable throughout the round.
function restricted(view, job, jobs) {
  const own = new Set(job.paths)
  const hidden = new Set(jobs.filter(j => j !== job).flatMap(j => j.paths))
  const written = new Set()
  return {
    written,
    allow(path, write = false) {
      ensure(!hidden.has(path) && (!write || own.has(path)), 'UNSAFE_PATH')
      return view.allow(path, write)
    },
    record(path, value) {
      ensure(own.has(path), 'WRITE_MISMATCH')
      view.record(path, value)
      written.add(path)
    },
    list(args) {
      const page = view.list(args)
      return { ...page, paths: page.paths.filter(p => !hidden.has(p)) }
    },
    diff: view.diff
  }
}

export async function dispatch(context, host, jobs) {
  const { view, signal } = context
  const cancel = new AbortController()
  const combined = AbortSignal.any([signal, cancel.signal])
  const executions = []
  let parallelism = 0
  for (let offset = 0; offset < jobs.length;) {
    abortIfNeeded(signal)
    const capacity = host.capacity?.() ?? 1
    ensure(Number.isSafeInteger(capacity) && capacity > 0, 'CAPACITY')
    const batch = jobs.slice(offset, offset + capacity)
    parallelism = Math.max(parallelism, batch.length)
    const selection = await host.selectModel?.(context.run.stage, combined)
    let failure
    const results = await Promise.allSettled(batch.map(async job => {
      try {
        const scoped = restricted(view, job, jobs)
        const result = await host.delegate({ ...context, selection, childId: job.childId, task: job.task,
          writePaths: job.paths, signal: combined, view: scoped })
        ensure(job.child === result?.child, 'BAD_RESULT')
        return { task: job.task?.id ?? null, child: job.child, output: result.output, observed: scoped.written }
      } catch (error) {
        failure ??= error
        if (error.code === 'CLEANUP_FAILED') failure = error
        cancel.abort()
        throw error
      }
    }))
    if (failure) throw failure
    executions.push(...results.map(row => row.value))
    // Reconcile all completed writes before handling an escalation or bad result.
    if (results.some(({ value }) => !validChangeSummary(value.output) || !value.observed.size)) break
    offset += batch.length
  }
  return { executions, parallelism }
}

export function reconcileRound(run, result, before, after) {
  const old = new Map(before.files.map(f => [f.path, f.digest]))
  const now = new Map(after.files.map(f => [f.path, f.digest]))
  for (const entry of result.executions) {
    entry.paths = [...entry.observed].filter(p => old.get(p) !== now.get(p))
    if (run.testsFirst && entry.task && entry.paths.length) {
      const task = roundTasks(run).find(t => t.id === entry.task)
      ensure(task.testPaths.some(path => entry.paths.includes(path) && now.has(path)), 'TESTS_FIRST')
    }
  }
}
