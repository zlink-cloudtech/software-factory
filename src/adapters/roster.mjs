import { spawnSync } from 'node:child_process'
import { botMap, orcaNameKey, orcaTeam, ORCA_ROLES as roles, WORKFLOW, EVIDENCE_ROLE } from '../contract.mjs'

// A saved pre-tech binding cannot identify an additional bot by name alone.
// Switching to a fresh instance archives the old IDs and file ownership.
export function assertCurrentBinding({ orcaBots, orcaBotIds }) {
  for (const mapping of [orcaBots, orcaBotIds]) {
    if (mapping && !Object.hasOwn(mapping, 'tech') && roles.every(role => role === 'tech' || Object.hasOwn(mapping, role))) {
      throw Error('Orca 安装记录为旧六岗绑定，缺少技术规划岗 tech 的独立身份。' +
        '请使用 factory install orca --setup --team-name <新团队名> --bot-prefix <新前缀> 创建新实例，保留原绑定。')
    }
  }
}

// Always address this computer. Offers are one-shot even when the receipt is
// lost. Never print CLI diagnostics or unrelated entries from the owner's list.
function nativeBot(...args) {
  const response = spawnSync('orca', ['bot', ...args, '--environment', 'local', '--json'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000, maxBuffer: 4 * 1024 * 1024
  })
  if (response.status !== 0) return null
  try {
    const reply = JSON.parse(response.stdout)
    return reply.ok === true ? reply.result : null
  } catch { return null }
}

export function inspectRoster(team, instance, expectedIds) {
  assertCurrentBinding({ orcaBotIds: expectedIds })
  const selected = orcaTeam(instance)
  const names = botMap(team, undefined, selected)
  const entries = nativeBot('list')?.bots
  if (!Array.isArray(entries)) throw Error('无法读取本机 Orca 机器人名单，请检查 Orca 服务及 CLI')
  const bots = roles.map(role => {
    const name = names[role]
    const key = orcaNameKey(name)
    const found = entries.filter(bot => orcaNameKey(bot?.name) === key)
    if (found.length > 1 || roles.some(other => other !== role && orcaNameKey(names[other]) === key)) {
      return { role, name, status: 'duplicate' }
    }
    if (!found.length) return { role, name, status: 'missing' }
    // A history name that only differs by case or width must never be treated as the bound bot.
    if (found[0].name !== name) return { role, name, status: 'duplicate' }
    const { id, paused } = found[0]
    if (typeof id !== 'string' || !id.trim() || (paused !== undefined && typeof paused !== 'boolean')) {
      throw Error('Orca 机器人身份或暂停状态无效，已停止预检')
    }
    return { role, name, id: id.trim(), status: paused ? 'paused' : 'ready' }
  })
  for (const bot of bots) {
    if (bot.id && expectedIds !== undefined && expectedIds?.[bot.role] !== bot.id) bot.status = 'id-mismatch'
    if (bot.id && bots.some(other => other !== bot && other.id === bot.id)) bot.status = 'duplicate'
  }
  return { ready: bots.every(bot => bot.status === 'ready'), bots, orcaTeam: selected }
}

export function purpose(team, role) {
  const definition = role === 'coordinator' ? team?.coordinator : team?.roles?.[role]
  const fallback = WORKFLOW.find(stage => stage.role === role)?.output ??
    (role === 'approve' ? EVIDENCE_ROLE : '整理验收条件、跟踪工单并汇总复盘。')
  const summary = typeof definition?.description === 'string' && definition.description.trim()
    ? definition.description : fallback
  return '软件工厂 ' + role + ' 岗位，' + (role==='coordinator' ? '默认接待本群机主，使用工厂技能中的 factory intake 提交需求、澄清和查进度，不直接派工或审批。' : '') + summary.replace(/\s+/g, ' ').trim().slice(0, 180)
}

// Only the explicit offer command invokes this function. Installation, preflight
// and the worker loop must never create a card implicitly.
export function offerRoster(team, instance, { agent = 'dsh', dryRun = false, expectedIds } = {}) {
  if (typeof agent !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(agent)) throw Error('无效的 Orca agent')
  const roster = inspectRoster(team, instance, expectedIds)
  const result = { ...roster, agent, dryRun, offered: [] }
  if (roster.ready) return { ...result, message: '所有岗位均已就绪，没有发送创建卡片。' }
  if (expectedIds !== undefined || roster.bots.some(bot => bot.status !== 'missing')) {
    const message = '发现已绑定、同名（含仅大小写不同）、重复或暂停的机器人，岗位未全部就绪。已停止发卡，请核对现有身份或选择新的团队实例。'
    if (dryRun) return { ...result, message }
    throw Error(message)
  }
  if (dryRun) return { ...result, message: '仅完成本机预检，尚未发卡。请先确认聊天中没有待处理的创建卡片。' }
  for (const { role, name } of roster.bots) {
    const receipt = nativeBot('create', '--offer', '--name', name, '--purpose', purpose(team, role), '--agent', agent)
    if (!receipt) throw Error('请从 Orca 机器人聊天执行。已确认发卡 ' + result.offered.length +
      ' 张，' + role + ' 的发卡结果未确认。已停止且未重试，请先核对聊天中的卡片。')
    result.offered.push(role)
  }
  return { ...result, message: '已请求创建所有岗位。请在 Orca 聊天中核实并接受各张卡片，再预检实际身份。请勿重复发卡。' }
}
