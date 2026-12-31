import { tools } from '../contract.mjs'
import { codeOf, ensure, failure } from '../core/errors.mjs'
import { runService } from '../core/run.mjs'
import { validateInput } from '../core/rules.mjs'
import { storeFor } from '../local/store.mjs'
import { workspaceAt } from '../local/workspace.mjs'
import { bindHost } from './bindings.mjs'
import { roleScope } from './roles.mjs'

export const name = 'software-factory'
export const inject = ['tools', 'subagents', 'workingDirectory', 'approval', 'userQuestions', 'sandboxPolicy', 'shell', 'fs']

const maxToolText = 8192

const excerpt = text => Array.from(text).slice(0, 96).join('')

function renderResult(value) {
  const full = JSON.stringify(value)
  if (full.length <= maxToolText || !value.run) return full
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
  compact.candidate = shown
  omitted.add('candidate.summary')
  if (json().length <= maxToolText) return json()

  shown.files = files.map(({ path }) => ({ path }))
  omitted.add('candidate.files.metadata')
  if (json().length <= maxToolText) return json()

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
  const fits = () => json().length <= maxToolText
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

function renderText(tool, value) {
  if (tool !== 'factory_diff' || value.ok === false) return renderResult(value)
  // DSH can trim tool content at 8192 code points. Escape only the header
  // so every page fits, leaving the structured value intact for tools/result.
  const { path, offset, next, text } = value
  return JSON.stringify({ path, offset, next }) + '\n' + text
}

export function apply(ctx) {
  const scope = roleScope(ctx)
  const unansweredSteps = new WeakSet()
  for (const [tool, [description, parameters]] of Object.entries(tools)) {
    ctx.tools.register({
      name: tool, description, parameters,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_, value) => [{ type: 'text', text: renderText(tool, value) }]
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
