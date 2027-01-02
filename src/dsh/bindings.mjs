import { agentOptions, observing, resolveModel, routeId } from './models.mjs'
import { isDeepStrictEqual } from 'node:util'
import { checkCommands, limits, outputs } from '../contract.mjs'
import { abortIfNeeded, ensure, FactoryError } from '../core/errors.mjs'
import { validateCheck } from '../core/rules.mjs'
import { digest } from '../identity.mjs'
import { planningSkill, taskFor } from './roles.mjs'

async function settle(handle, signal) {
  let teardown
  function dispose() {
    teardown ??= Promise.resolve().then(() => handle.dispose())
    return teardown
  }
  const cancel = () => { void dispose().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) cancel()
  try {
    const result = await handle.result
    abortIfNeeded(signal)
    ensure(result.stopReason !== 'aborted', 'CANCELLED')
    ensure(result.stopReason === 'completed', 'HOST_FAILURE')
    ensure(result.structured, 'BAD_RESULT')
    return result.structured
  } finally {
    signal.removeEventListener('abort', cancel)
    // A completed activation can still report failed teardown via dispose().
    try { await dispose() }
    catch { throw new FactoryError('CLEANUP_FAILED') }
  }
}

const sandboxErrors = new Set([
  'SANDBOX_UNAVAILABLE', 'SANDBOX_DENIED', 'SANDBOX_PREPARATION_FAILED',
  'SANDBOX_INVALID_TEMP_ROOT', 'SANDBOX_INVALID_ROOT'
])

// Only fixed classifications leave the shell boundary. Output may contain
// private paths, tokens, fixture contents and untrusted instructions.
function failureHints(result) {
  if (!result.exitCode) return []
  const text = [result.stdout, result.stderr].map(v => v?.text?.slice(-8192) ?? '').join('\n')
  const hints = {
    assertion: /AssertionError|assertion failed|expected .*received/i,
    syntax: /SyntaxError|unexpected token|parse error/i,
    type: /TypeError|error TS\d+/,
    dependency: /MODULE_NOT_FOUND|Cannot find (?:module|package)|command not found|ModuleNotFoundError/i,
    permission: /EACCES|EPERM|permission denied/i,
    timeout: /\btimed? ?out\b/i
  }
  return Object.keys(hints).filter(key => hints[key].test(text))
}

export function bindHost(ctx, scope, exec, root) {
  const parent = exec.agent
  const assertLocal = () => scope.local(parent, root)

  async function shell(command, signal, timeoutMs) {
    abortIfNeeded(signal)
    const policy = assertLocal()
    let result
    try {
      const options = ctx.shell.resolve({
        command, workdir: root, timeoutMs, onExpiry: 'kill', stdoutMaxBytes: 32768, signal,
        sandboxPolicy: { mode: policy.mode, workspaceRoot: root, sessionId: parent.session.id }
      })
      result = await (await ctx.shell.execute(options)).result()
    } catch (error) {
      abortIfNeeded(signal)
      throw new FactoryError(sandboxErrors.has(error?.code) ? 'SANDBOX' : 'HOST_FAILURE')
    }
    abortIfNeeded(signal)
    validateCheck(result)
    return result
  }

  return {
    assertLocal,
    capacity() {
      const available = ctx.subagents.capacityOf?.(parent)
      return available ? available.limit - available.running : 1
    },
    async ask(question, signal) {
      assertLocal()
      try {
        return await ctx.userQuestions.ask({ agent: parent, questions: [question], signal, timeoutMs: limits.approvalMs })
      } catch {
        throw new FactoryError('CLARIFY_UNANSWERED')
      }
    },
    async confirm(action, run, signal) {
      const label = action === 'close' ? '关闭未完成运行，保留文件并释放运行名额' : '恢复中断阶段，允许后续重新执行'
      return ctx.approval.request({
        agent: parent, toolName: exec.name, callId: exec.callId, signal,
        reason: label + '。运行 ' + run.id + '，版本 ' + run.revision +
          '。请先核对分支、暂存区和工作树，确认没有残留进程。仅授权本次操作。'
      })
    },
    selectModel(stage, signal) {
      return resolveModel(ctx, parent, stage, signal)
    },
    async delegate({ run, childId, view, signal, stats, task, writePaths, selection, recordModel }) {
      abortIfNeeded(signal)
      const provider = ctx.subagents.getProvider('spawn')
      ensure(provider?.continuable === true && provider.inheritsParentContext === false &&
        provider.capabilities?.outputSchema === true && provider.capabilities.depthLimit === true, 'CAPABILITY_MISSING')
      const { stage } = run
      const { active, release } = scope.bind(childId, {
        stage, task, root, parent: parent.session.id, view, signal, stats,
        files: run.candidates.at(-1)?.files, run
      })
      try {
        if (selection) {
          ensure(provider.capabilities.agentOptions, 'CAPABILITY_MISSING')
          const confirm = recordModel(childId, task, selection)
          let previous
          observing.set(childId, options => {
            const actual = routeId(options)
            if (actual && actual !== previous) {
              confirm(actual)
              previous = actual
            }
          })
        }
        const handle = await ctx.subagents.startActivation({
          ...(selection ? { agentOptions: agentOptions(selection.resolvedModel) } : {}),
          provider: 'spawn', parent, childId, cwd: root, label: 'Factory · ' + stage + (task ? ' · ' + task.id : ''), delivery: 'caller',
          maxDepth: 1, outputSchema: outputs[stage], signal, prompt: [{ type: 'text', text: taskFor(run, task, writePaths) }]
        })
        const output = await settle(handle, signal)
        abortIfNeeded(signal)
        ensure(handle.childId === childId && !active.invalid, 'BAD_RESULT')
        if (stage === 'review' || stage === 'design_review') {
          ensure(isDeepStrictEqual(active.review, output), 'REVIEW_INCOMPLETE')
        }
        return {
          output, child: digest(childId), inspected: active.inspected, readPaths: active.readPaths,
          ...(stage === 'product' ? { planningSkill } : {})
        }
      } catch (error) {
        if (['NO_ADAPTER', 'UNKNOWN_MODEL', 'MODEL_UNAVAILABLE'].includes(error.code)) {
          throw new FactoryError('MODEL_UNAVAILABLE')
        }
        throw error
      } finally {
        observing.delete(childId)
        release()
      }
    },
    async check(command, signal) {
      ensure(checkCommands.includes(command), 'CHECK_MISSING')
      // Some DSH executors accept a policy without enforcing it. Only run
      // project code after a harmless foreground probe proves confinement.
      const probe = await shell(':', signal, 5000)
      ensure(probe.exitCode === 0, 'SANDBOX')
      const result = await shell(command, signal, limits.checkMs)
      const { exitCode, sandbox, timedOut, aborted, signal: killed } = result
      return { exitCode, sandbox, timedOut, aborted, signal: killed, hints: failureHints(result) }
    }
  }
}
