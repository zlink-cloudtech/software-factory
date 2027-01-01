import { codeOf, failure } from '../core/errors.mjs'
import { matches, summary } from '../core/run.mjs'
import { digest } from '../identity.mjs'
import { storeFor } from '../local/store.mjs'
import { workspaceAt } from '../local/workspace.mjs'
import { manageProfile } from './profile.mjs'

export async function diagnose(command, id) {
  const workspace = workspaceAt(process.cwd())
  const signal = AbortSignal.timeout(30_000)
  if (['status', 'history', 'metrics'].includes(command)) await workspace.assertRoot(signal)
  const store = storeFor(workspace.root)
  if (command === 'history') return { ok: true, events: store.history(id) }
  if (command === 'metrics') return { ok: true, ...store.metrics() }
  if (command === 'status') {
    const run = store.latest()
    return { ok: true, workspaceKey: digest(workspace.root), run: summary(run),
      matches: run ? await matches(workspace, run, signal) : null }
  }

  const checks = {}
  try {
    const profile = manageProfile('doctor')
    checks.dsh = { ok: profile.installed, ...profile }
    if (!profile.installed) checks.dsh.message = '需要执行 factory install dsh。'
  } catch (error) { checks.dsh = failure(codeOf(error)) }
  try {
    const current = await workspace.snapshot(signal)
    checks.project = { ok: true, command: workspace.start(current) }
  } catch (error) { checks.project = failure(codeOf(error)) }
  try {
    const run = store.latest()
    const active = run && !['closed', 'ready'].includes(run.stage)
    checks.storage = active ? { ...failure('ACTIVE'), run: summary(run) } : { ok: true }
  } catch (error) { checks.storage = failure(codeOf(error)) }
  return { ok: Object.values(checks).every(check => check.ok), node: process.versions.node,
    workspaceKey: digest(workspace.root), checks }
}

function runLine(run) {
  if (!run) return '当前目录没有运行记录。'
  return [
    run.id, 'v' + run.revision, run.stage, '候选 ' + run.rounds, run.updatedAt,
    run.specVersion !== undefined && ('需求 v' + run.specVersion + (run.confirmed ? ' 已确认' : ' 未确认') + '  方案 v' + run.designVersion),
    run.iteration && ('迭代 ' + run.iteration + '/' + run.iterations + '  派发轮次 ' + run.buildRound +
      '  任务 ' + run.completed + '/' + run.tasks + '  本轮 ' + run.roundSize + '  最近并行度 ' + run.parallelism),
    run.pendingSince && '尚未收尾 ' + run.pendingSince,
    run.reason && run.reason + ' ' + failure(run.reason).message
  ].filter(Boolean).join('  ')
}

export function format(result) {
  if (result.checks) {
    const lines = ['Node.js ' + result.node]
    for (const [name, check] of Object.entries(result.checks)) {
      lines.push([check.ok ? '✓' : '✗', name, check.version, check.command, check.code, check.message].filter(Boolean).join(' '))
      if (check.run) lines.push(runLine(check.run))
    }
    return lines.join('\n')
  }
  if (result.issues) return result.ok ? '文档检查通过，共 ' + result.pages + ' 页。' : result.issues.join('\n')
  if (!result.ok) return result.code + '  ' + result.message
  if (result.action) {
    const state = result.installed ? '已安装' : '未安装'
    const note = result.dryRun ? (result.wouldChange ? '预演，需要变更' : '预演，无需变更') :
      result.changed ? '变更完成，请重启 DSH Web' : '无需变更'
    return 'DSH Web  Factory  ' + state + '  ' + note
  }
  if ('run' in result) return runLine(result.run) + (result.matches === false ? '\n当前现场与记录不符或无法核对。' : '')
  if (result.events) return result.events.map(e => [
    e.at, e.id, 'v' + e.revision, e.stage, e.kind, e.stage !== e.nextStage && '→ ' + e.nextStage,
    e.iteration && ('迭代 ' + e.iteration + ' 派发轮次 ' + e.buildRound), e.designVerdict && '方案 ' + e.designVerdict,
    e.taskCount && '任务 ' + e.taskCount, e.parallelism && '并行度 ' + e.parallelism,
    e.round && '候选 ' + e.round, e.durationMs !== null && e.durationMs + 'ms',
    e.exitCode !== null && '退出码 ' + e.exitCode, e.verdict, e.reason, e.denied && '工具拒绝 ' + e.denied
  ].filter(Boolean).join('  ')).join('\n') || '没有匹配的事件。'
  if (result.stages) return [
    '运行 ' + result.runs + '  ready ' + result.ready + '  blocked ' + result.blocked + '  closed ' + result.closed + '  进行中 ' + result.active,
    '待收尾 ' + result.pending + '  修复 ' + result.repairs + '  检查失败 ' + result.checkFailures +
      '  评审要求修改 ' + result.reviewChanges + '  工具拒绝 ' + result.denied,
    '方案退回 ' + result.designReturns + '  迭代通过 ' + result.iterations + '  派发轮次 ' + result.buildRounds +
      '  任务 ' + result.tasks + '  峰值并行度 ' + result.peakParallelism,
    ...result.stages.map(s => s.stage + '  ' + s.attempts + ' 次  平均 ' + s.meanMs + 'ms  最长 ' + s.maxMs + 'ms'),
    ...result.reasons.map(r => r.reason + '  ' + r.count)
  ].join('\n')
  return [...result.references, ...result.gaps].join('\n')
}
