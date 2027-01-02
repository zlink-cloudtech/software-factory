import { randomUUID } from 'node:crypto'
import { limits, terminal } from '../contract.mjs'
import { digest } from '../identity.mjs'
import { abortIfNeeded, codeOf, ensure, failure, FactoryError } from './errors.mjs'
import { blocked, clarificationAnswer, prepareStep, questionOptions, recoverable, validateInput } from './rules.mjs'
import { decide, confirmationId } from './delivery.mjs'
import { designOf, productOf, roundTasks } from './design.mjs'
import { assignments, dispatch, reconcileRound } from './dispatch.mjs'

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
    recoverable: run.schema === 2 && Boolean(pending || recoverable.has(block?.reason)),
    ...(run.schema === 2 ? {
      specVersion: run.specs.length, confirmed: Boolean(run.specs.at(-1)?.confirmation) && !['product', 'clarify'].includes(stage),
      designVersion: run.designs.length, iterations: designOf(run)?.iterations.length ?? 0,
      iteration: run.cursor?.iteration ?? null, buildRound: run.cursor?.round ?? null,
      tasks: designOf(run)?.tasks.length ?? 0,
      completed: candidates.filter(c => !c.repairs && c.designVersion === run.designs.length)
        .reduce((n, c) => n + c.executions.length, 0),
      roundSize: run.cursor ? roundTasks(run).length : 0,
      parallelism: candidates.at(-1)?.parallelism ?? 0,
      nextAction: terminal(stage) ? null : block || pending ? 'inspect' : 'factory_step'
    } : {})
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
    ...(run.stage === 'product' && run.clarifications.length ? { clarification: run.clarifications.at(-1) } : {}),
    ...(run.planningSkill ? { planningSkill: run.planningSkill } : {}),
    request: run.request, product: productOf(run) ?? null, plan: designOf(run) ?? run.plan ?? null, candidate, command: run.command
  }
}

function newRun(owner, request, workspace, before) {
  return {
    schema: 2, id: randomUUID(), owner, revision: 0, createdAt: new Date().toISOString(),
    request, stage: 'product', baseline: before.baseline, fingerprint: before.fingerprint,
    command: workspace.start(before), testsFirst: workspace.requiresTestsFirst(before),
    specs: [], designs: [], cursor: null, draft: null, question: null, clarifications: [],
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
  const id = run.id + (run.specs.length ? '-v' + run.specs.length : '') + '-q' + (run.clarifications.length + 1)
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
    ...run, stage: 'product', question: null,
    clarifications: [...run.clarifications, { id, question, answer }]
  }, { kind: 'clarified', stage: 'clarify' })
}

async function confirmProduct(run, host, workspace, signal, tx) {
  ensure(await matches(workspace, run, signal), 'DRIFT')
  const id = confirmationId(run)
  const { spec, criteria } = productOf(run)
  const detail = [
    '背景 / Background', spec.background, '目标 / Goal', spec.goal, '场景 / Scenarios', ...spec.scenarios, '范围 / Scope', ...spec.scope,
    '排除 / Exclusions', ...spec.nonGoals, '约束 / Constraints', ...spec.constraints,
    '事实 / Facts', ...spec.facts.map(f => f.source + ' — ' + f.text),
    '假设 / Assumptions', ...spec.assumptions, '验收 / Acceptance',
    ...criteria.map(c => c.id + ' · ' + c.text + ' — ' + c.verify),
    ...spec.hostChecks.map(c => c.criterion + ' · ' + c.reference + ' · ' + c.path)
  ].join('\n')
  const options = [{ label: '确认需求 / Confirm', description: '进入技术设计和自动实现 / Start design and delivery' },
    { label: '修改需求 / Revise', description: '返回产品经理，或直接填写修改意见 / Provide feedback instead' }]
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.approvalMs)])
  const reply = await host.ask({ id, question: '确认这份需求？ / Confirm specification v' + run.specs.length + '?',
    header: '需求确认 / Specification', detail, options, multiSelect: false }, deadline)
  abortIfNeeded(signal)
  ensure(!deadline.aborted, 'CLARIFY_UNANSWERED')
  const answer = clarificationAnswer(id, options, reply)
  ensure(await matches(workspace, run, signal), 'DRIFT')
  abortIfNeeded(signal)
  host.assertLocal()
  const confirmed = reply.answers[0].selected[0] === options[0].label
  const record = { ...run.specs.at(-1), confirmation: confirmed ? id : null, feedback: confirmed ? null : answer }
  return tx.commit({ ...run, specs: [...run.specs.slice(0, -1), record],
    stage: confirmed ? 'architect' : 'product', draft: confirmed ? null : record.product, feedback: record.feedback },
  { kind: confirmed ? 'confirmed' : 'revision_requested', stage: 'confirm_spec' })
}

async function executeStage(current, signal, tx, workspace, host, warnings) {
  const { stage } = current
  const before = await workspace.snapshot(signal).catch(e => {
    abortIfNeeded(signal)
    if (codeOf(e) === 'GIT_FAILURE') throw e
    return null
  })
  if (!before || !baselineMatches(current, before) || current.fingerprint !== before.fingerprint) {
    return tx.commit(blocked(current, 'DRIFT'), { kind: 'blocked', stage, reason: 'DRIFT' })
  }
  const jobs = ['build', 'repair'].includes(stage) ? assignments(current) : null
  const childId = jobs || stage === 'check' ? null : randomUUID()
  const child = jobs ? jobs[0].child : childId && digest(childId)
  const pending = { stage, child, at: new Date().toISOString(),
    jobs: jobs?.map(j => ({ child: j.child, task: j.task?.id ?? null })) }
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
    function recordModel(id, task, selection) {
      const key = digest(id)
      if (tx.recordSelection(run, key, task?.id ?? null, selection)) warnings.push(selection)
      return actual => tx.confirmModel(run, key, actual)
    }
    const context = { run, childId, view, signal: execution, stats, recordModel }
    if (!jobs && childId) context.selection = await host.selectModel?.(stage, execution)
    const result = stage === 'check'
      ? await host.check(run.command, execution)
      : jobs ? await dispatch(context, host, jobs) : await host.delegate(context)
    abortIfNeeded(execution)
    host.assertLocal()
    const after = await workspace.snapshot(execution)
    ensure(baselineMatches(run, after), 'DRIFT')
    if (jobs) {
      view.reconcile(after)
      reconcileRound(run, result, before, after)
    }
    next = decide(run, result, after, elapsed(), view.canWrite)
    if (stage === 'check' && result.exitCode !== 0) reason = 'CHECK_FAILED'
    if (stage === 'review' && next.candidates.at(-1).review.verdict !== 'pass') reason = 'FINDINGS'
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
    cursor: current.cursor, durationMs: elapsed(), reason: next.block?.reason ?? reason, denied: stats.denied })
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
    const warnings = []
    const updated = await store.exclusive(async tx => {
      const run = tx.latest()
      if (name === 'factory_start') {
        ensure(!run || terminal(run.stage), 'ACTIVE')
        const before = await workspace.snapshot(signal)
        host.assertLocal()
        abortIfNeeded(signal)
        return tx.commit(newRun(owner, args.request, workspace, before), { kind: 'created', stage: 'product' })
      }
      ensure(run && run.id === args.id, 'NOT_FOUND')
      ensure(run.revision === args.revision, 'STALE')
      ensure(!terminal(run.stage), 'TERMINAL')
      if (name === 'factory_close') {
        await confirm('close', run, host, signal)
        return tx.commit({ ...run, stage: 'closed', pending: null, block: null }, { kind: 'closed', stage: run.stage })
      }
      ensure(run.owner === owner, 'NOT_OWNER')
      ensure(run.schema === 2, 'SPEC_REQUIRED')
      if (name === 'factory_resume') return restore(run, host, workspace, signal, tx)
      if (name !== 'factory_step') throw new FactoryError('INVALID_INPUT')
      if (run.pending) {
        return tx.commit(blocked(run, 'INTERRUPTED'), { kind: 'blocked', stage: run.stage, reason: 'INTERRUPTED' })
      }
      if (run.stage === 'confirm_spec') return confirmProduct(run, host, workspace, signal, tx)
      if (run.stage === 'clarify') return clarify(run, host, workspace, signal, tx)
      const current = prepareStep(run)
      return executeStage(current, signal, tx, workspace, host, warnings)
    })
    const response = present(updated, owner)
    if (warnings.length) response.modelWarnings = warnings
    return response
  }
}
