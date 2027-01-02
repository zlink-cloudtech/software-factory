import { describeModel } from '../core/models.mjs'
import { tools } from '../contract.mjs'
import { codeOf, ensure, failure } from '../core/errors.mjs'
import { runService } from '../core/run.mjs'
import { validateInput } from '../core/rules.mjs'
import { storeFor } from '../local/store.mjs'
import { workspaceAt } from '../local/workspace.mjs'
import { bindHost } from './bindings.mjs'
import { roleScope } from './roles.mjs'

export const name = 'software-factory'
export const inject = ['llm', 'tools', 'subagents', 'workingDirectory', 'approval', 'userQuestions', 'sandboxPolicy', 'shell', 'fs']

const maxToolText = 8192

const excerpt = text => Array.from(text).slice(0, 96).join('')

function renderResult(value, budget) {
  const full = JSON.stringify(value)
  if (full.length <= budget || !value.run) return full
  // DSH limits the rendered text. Keep the state and decision evidence in a
  // complete JSON object. The structured result still contains the full data.
  const { ok, owner, run, blocker, question, matches, command, planningSkill, candidate } = value
  const compact = { ok, owner, run, blocker, question, matches, command, planningSkill }
  const omitted = new Set(Object.keys(value).filter(key => key !== 'candidate' && !Object.hasOwn(compact, key)))
  const json = () => JSON.stringify({ ...compact, omitted: [...omitted] })
  if (!candidate) {
    if (candidate === null) compact.candidate = null
    return json()
  }

  const { round, writer, fingerprint, files, check, review } = candidate
  const evidence = review && {
    ...review, evidenceCount: review.evidence.length, findingCount: review.findings.length
  }
  const shown = { round, writer, fingerprint, fileCount: files.length, files, check, review: evidence }
  if (candidate.executions) {
    Object.assign(shown, { cursor: candidate.cursor, designVersion: candidate.designVersion,
      executionCount: candidate.executions.length, repairs: candidate.repairs, parallelism: candidate.parallelism })
    omitted.add('candidate.executions')
  }
  compact.candidate = shown
  omitted.add('candidate.summary')
  if (json().length <= budget) return json()

  shown.files = files.map(({ path }) => ({ path }))
  omitted.add('candidate.files.metadata')
  if (json().length <= budget) return json()

  // Preserve each verdict's ID and Boolean even when its explanation is long.
  if (review) {
    shown.review = {
      verdict: review.verdict, reviewer: review.reviewer, fingerprint: review.fingerprint,
      evidenceCount: evidence.evidenceCount, findingCount: evidence.findingCount,
      evidence: review.evidence.map(({ id, satisfied }) => ({ id, satisfied })),
      findings: []
    }
    if (review.evidence.length) omitted.add('candidate.review.evidence.reason')
    if (review.findings.length) omitted.add('candidate.review.findings')
  }
  shown.files = []
  omitted.add('candidate.files.paths')
  const fits = () => json().length <= budget
  function append(items, item) {
    items.push(item)
    if (!fits()) items.pop()
  }

  // Keep findings and complete paths where possible, then add explanations.
  for (const finding of review?.findings ?? []) append(shown.review.findings, excerpt(finding))
  if (review?.findings.every((finding, i) => shown.review.findings[i] === finding)) {
    omitted.delete('candidate.review.findings')
  }
  for (const { path } of files) append(shown.files, { path })
  if (shown.files.length === files.length) omitted.delete('candidate.files.paths')
  for (const [i, finding] of (review?.evidence ?? []).entries()) {
    const row = shown.review.evidence[i]
    row.reason = excerpt(finding.reason)
    if (!fits()) delete row.reason
  }
  if (review?.evidence.every(({ reason }, i) => shown.review.evidence[i].reason === reason)) {
    omitted.delete('candidate.review.evidence.reason')
  }
  return json()
}

function acceptanceSummary({ run, owner, candidate, blocker, matches }) {
  if (run?.stage !== 'ready' && run?.stage !== 'blocked') return ''
  const lines = [`Factory acceptance · ${run.stage}`, '', `- Run ID: ${run.id}`]
  if (owner === false) {
    lines.push('- Acceptance evidence is available in the original session.')
    return lines.join('\n')
  }
  if (blocker) lines.push(`- Blocked at ${blocker.stage} (${blocker.code})`)
  if (candidate) lines.push(`- Recorded candidate: #${candidate.round}`)
  const { check, review } = candidate ?? {}
  lines.push(`- Project check: ${check ? `${check.command} (exit ${check.exitCode})` : 'no recorded result'}`)
  if (review) {
    const met = review.evidence.filter(row => row.satisfied).length
    lines.push(`- Independent review: ${review.verdict} (${met}/${review.evidence.length} criteria met)`)
  } else {
    lines.push('- Independent review: no recorded result')
  }
  if (matches === false) lines.push('- Current worktree could not be matched to this candidate.')
  return lines.join('\n')
}

function renderContent(tool, value) {
  if (tool === 'factory_diff' && value.ok !== false) {
    // Escape only the header so every diff page fits the text limit.
    const { path, offset, next, text } = value
    return [{ type: 'text', text: JSON.stringify({ path, offset, next }) + '\n' + text }]
  }
  const notices = (value.modelWarnings ?? []).map(row => '⚠ ' + describeModel(row))
  // A step can span several batches if settings change while jobs run.
  if (notices.join('\n').length > 1200) notices.splice(1, notices.length, '更多模型降级记录见 factory history。')
  const summary = [...notices, acceptanceSummary(value)].filter(Boolean).join('\n')
  // DSH Web previews the first text block. Keep the JSON evidence available
  // to the model and leave room for the preview in the combined text budget.
  const details = { type: 'text', text: renderResult(value, maxToolText - summary.length) }
  return summary ? [{ type: 'text', text: summary }, details] : [details]
}

export function apply(ctx) {
  const scope = roleScope(ctx)
  const unansweredSteps = new WeakSet()
  for (const [tool, [description, parameters]] of Object.entries(tools)) {
    ctx.tools.register({
      name: tool, description, parameters,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_, value) => renderContent(tool, value)
      },
      async execute(args, exec) {
        try {
          ensure(scope.permits(exec.agent, tool) && !exec.host && !exec.parent, 'CAPABILITY_MISSING')
          if (tool === 'factory_step' && unansweredSteps.has(exec.toolStep)) {
            return failure('CLARIFY_UNANSWERED')
          }
          const child = scope.binding(exec.agent)
          if (child) {
            validateInput(tool, args)
            scope.local(exec.agent, child.root)
            if (tool === 'factory_files') return child.view.list(args)
            ensure(tool === 'factory_diff', 'CAPABILITY_MISSING')
            return await child.view.diff(args, exec.signal)
          }
          const session = exec.agent.session
          const directory = ctx.workingDirectory.get(session)
          scope.local(exec.agent, directory)
          const workspace = workspaceAt(directory)
          const host = bindHost(ctx, scope, exec, workspace.root)
          const call = runService({ workspace, store: storeFor(workspace.root), sessionId: session.id, host })
          return await call(tool, args, exec.signal)
        } catch (error) {
          // DSH persists tool content. Never echo unknown exception text.
          const code = codeOf(error)
          if (tool === 'factory_step' && code === 'CLARIFY_UNANSWERED') {
            // A returned Factory failure is still a successful host tool
            // dispatch, so DSH can end the turn with this result.
            if (exec.toolStep) unansweredSteps.add(exec.toolStep)
            exec.concludeTurn()
          }
          return failure(code)
        }
      }
    })
  }
}
