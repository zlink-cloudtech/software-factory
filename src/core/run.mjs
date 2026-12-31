import { randomUUID } from 'node:crypto'
import { limits, terminal } from '../contract.mjs'
import { digest } from '../identity.mjs'
import { abortIfNeeded, codeOf, ensure, failure, FactoryError } from './errors.mjs'
import { blocked, clarificationAnswer, decide, prepareStep, questionOptions, recoverable, validateInput } from './rules.mjs'

function baselineMatches(run, current) {
  const { head, branch, index } = run.baseline
  return head === current.baseline.head && branch === current.baseline.branch && index === current.baseline.index
}

export async function matches(workspace, run, signal) {
  try {
    const current = await workspace.snapshot(signal)
    return baselineMatches(run, current) && run.fingerprint === current.fingerprint
  } catch { return false }
}

export function summary(run) {
  if (!run) return null
  const { id, revision, stage, updatedAt, candidates, pending, block } = run
  return {
    id, revision, stage, updatedAt, rounds: candidates.length,
    pendingSince: pending?.at ?? null, reason: block?.reason ?? null,
    recoverable: Boolean(pending || recoverable.has(block?.reason))
  }
}

function present(run, owner) {
  if (!run) return { ok: true, run: null }
  const state = summary(run)
  if (run.owner !== owner) return { ok: true, run: state, owner: false }
  const candidate = run.candidates.at(-1) ?? null
  let blocker = null
  if (run.block) {
    const { reason, stage } = run.block
    blocker = { ...failure(reason), stage }
    if (stage === 'build' || stage === 'repair') {
      blocker.message += ' 当前阶段可能已修改工作树，且未登记新候选。请保留文件并核对现场。'
    }
    blocker.message += state.recoverable
      ? ' 排除故障、确认没有残留进程且现场与阶段开始时一致后，才可在原会话请求单次恢复授权。'
      : ' 当前阻塞不支持恢复。人工核对现场后，可以请求单次授权关闭运行。'
  }
  return {
    ok: true, owner: true, run: state, blocker, question: run.question,
    ...(run.stage === 'plan' && run.clarifications.length ? { clarification: run.clarifications.at(-1) } : {}),
    ...(run.planningSkill ? { planningSkill: run.planningSkill } : {}),
    request: run.request, plan: run.plan, candidate, command: run.command
  }
}

function newRun(owner, request, workspace, before) {
  return {
    schema: 1, id: randomUUID(), owner, revision: 0, createdAt: new Date().toISOString(),
    request, stage: 'plan', baseline: before.baseline, fingerprint: before.fingerprint,
    command: workspace.start(before), testsFirst: workspace.requiresTestsFirst(before),
    plan: null, draft: null, question: null, clarifications: [],
    candidates: [], pending: null, block: null
  }
}

async function confirm(action, run, host, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.approvalMs)])
  const response = await host.confirm(action, summary(run), deadline)
  abortIfNeeded(deadline)
  ensure(response === 'allowed-once', 'AUTH_REQUIRED')
  host.assertLocal()
}

async function restore(run, host, workspace, signal, tx) {
  const stage = run.pending?.stage ?? run.block?.stage
  ensure(stage && (run.pending || recoverable.has(run.block.reason)), 'NOT_RECOVERABLE')
  ensure(await matches(workspace, run, signal), 'DRIFT')
  await confirm('resume', run, host, signal)
  ensure(await matches(workspace, run, signal), 'DRIFT')
  abortIfNeeded(signal)
  return tx.commit({ ...run, stage, pending: null, block: null }, { kind: 'resumed', stage })
}

async function clarify(run, host, workspace, signal, tx) {
  ensure(await matches(workspace, run, signal), 'DRIFT')
  const question = typeof run.question === 'string'
    ? { field: 'scope', header: 'Clarify scope', text: run.question, options: [] }
    : run.question
  const id = run.id + '-q' + (run.clarifications.length + 1)
  const options = questionOptions(question)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.approvalMs)])
  const reply = await host.ask({
    id, question: question.text, header: question.header, detail: question.field,
    ...(options.length ? { options } : {}), multiSelect: false
  }, deadline)
  abortIfNeeded(signal)
  ensure(!deadline.aborted, 'CLARIFY_UNANSWERED')
  const answer = clarificationAnswer(id, options, reply)
  ensure(await matches(workspace, run, signal), 'DRIFT')
  host.assertLocal()
  abortIfNeeded(signal)
  return tx.commit({
    ...run, stage: 'plan', question: null,
    clarifications: [...run.clarifications, { id, question, answer }]
  }, { kind: 'clarified', stage: 'clarify' })
}

async function executeStage(current, signal, tx, workspace, host) {
  const { stage } = current
  const before = await workspace.snapshot(signal).catch(e => {
    abortIfNeeded(signal)
    if (codeOf(e) === 'GIT_FAILURE') throw e
    return null
  })
  if (!before || !baselineMatches(current, before) || current.fingerprint !== before.fingerprint) {
    return tx.commit(blocked(current, 'DRIFT'), { kind: 'blocked', stage, reason: 'DRIFT' })
  }
  const childId = stage === 'check' ? null : randomUUID()
  const child = childId && digest(childId)
  const pending = { stage, child, at: new Date().toISOString() }
  abortIfNeeded(signal)
  host.assertLocal()
  const run = tx.commit({ ...current, testsFirst: current.testsFirst ?? workspace.requiresTestsFirst(before), pending },
    { kind: 'started', stage, child })
  const start = performance.now()
  const execution = AbortSignal.any([signal, AbortSignal.timeout(stage === 'check' ? limits.checkMs : limits.roleMs)])
  const stats = { denied: 0 }
  const elapsed = () => Math.round(performance.now() - start)
  let next, reason
  try {
    const view = workspace.view(before)
    const result = stage === 'check'
      ? await host.check(run.command, execution)
      : await host.delegate({ run, childId, view, signal: execution, stats })
    abortIfNeeded(execution)
    host.assertLocal()
    const after = await workspace.snapshot(execution)
    ensure(baselineMatches(run, after), 'DRIFT')
    if (stage === 'build' || stage === 'repair') view.reconcile(after)
    next = decide(run, result, after, elapsed())
    if (stage === 'check' && result.exitCode !== 0) reason = 'CHECK_FAILED'
    if (stage === 'review' && next.stage !== 'ready') reason = 'FINDINGS'
    abortIfNeeded(execution)
  } catch (e) {
    reason = codeOf(e, 'HOST_FAILURE')
    if (execution.aborted && reason !== 'CLEANUP_FAILED') {
      reason = execution.reason?.name === 'TimeoutError' ? 'TIMEOUT' : 'CANCELLED'
    }
    if (['DIRTY', 'UNSAFE_PATH', 'NOT_GIT_ROOT'].includes(reason)) reason = 'DRIFT'
    next = blocked(run, reason)
  }
  // A storage error here leaves the committed start pending. Never replay on
  // the assumption that a failed response means the work did not happen.
  return tx.commit(next, { kind: next.block ? 'blocked' : 'finished', stage, child,
    durationMs: elapsed(), reason: next.block?.reason ?? reason, denied: stats.denied })
}

export function runService({ workspace, store, sessionId, host }) {
  ensure(typeof sessionId === 'string' && sessionId.length, 'CAPABILITY_MISSING')
  const owner = digest(sessionId)
  return async (name, args, signal) => {
    validateInput(name, args)
    abortIfNeeded(signal)
    host.assertLocal()
    if (name === 'factory_status') {
      const run = store.latest()
      const response = present(run, owner)
      if (run?.stage === 'ready' && run.owner === owner) response.matches = await matches(workspace, run, signal)
      return response
    }
    const updated = await store.exclusive(async tx => {
      const run = tx.latest()
      if (name === 'factory_start') {
        ensure(!run || terminal(run.stage), 'ACTIVE')
        const before = await workspace.snapshot(signal)
        host.assertLocal()
        abortIfNeeded(signal)
        return tx.commit(newRun(owner, args.request, workspace, before), { kind: 'created', stage: 'plan' })
      }
      ensure(run && run.id === args.id, 'NOT_FOUND')
      ensure(run.revision === args.revision, 'STALE')
      ensure(!terminal(run.stage), 'TERMINAL')
      if (name === 'factory_close') {
        await confirm('close', run, host, signal)
        return tx.commit({ ...run, stage: 'closed', pending: null, block: null }, { kind: 'closed', stage: run.stage })
      }
      ensure(run.owner === owner, 'NOT_OWNER')
      if (name === 'factory_resume') return restore(run, host, workspace, signal, tx)
      if (name !== 'factory_step') throw new FactoryError('INVALID_INPUT')
      if (run.pending) {
        return tx.commit(blocked(run, 'INTERRUPTED'), { kind: 'blocked', stage: run.stage, reason: 'INTERRUPTED' })
      }
      if (run.stage === 'clarify') return clarify(run, host, workspace, signal, tx)
      const current = prepareStep(run)
      return executeStage(current, signal, tx, workspace, host)
    })
    return present(updated, owner)
  }
}
