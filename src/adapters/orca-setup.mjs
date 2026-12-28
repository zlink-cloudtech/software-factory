// Owner-led installation. Never submit a bot, create an offer, or post to a chat.
import { setTimeout as delay } from 'node:timers/promises'
import { botMap, orcaGroupName } from '../contract.mjs'
import { inspectRoster, purpose } from './roster.mjs'
import { withDesktop } from './orca-groups.mjs'

export function setupPlan(team, instance) {
  const names = botMap(team, undefined, instance)
  return {
    group: orcaGroupName(instance),
    newGroupReply: names.coordinator,
    bots: Object.entries(names).map(([role, name]) =>
      ({ role, name, purpose: purpose(team, role) }))
  }
}

export async function guideSetup(team, instance, {
  expectedIds, prepare, inspect = inspectRoster, log = console.error,
  wait = () => delay(3000), lock = withDesktop
}) {
  const plan = setupPlan(team, instance)
  const seen = new Map()
  let first = true
  let last
  let manual = false
  for (;;) {
    const report = inspect(team, instance, expectedIds)
    if (expectedIds !== undefined) {
      if (!report.ready) throw Error('已绑定的原生身份缺失或变更，请核对 factory bots --native。')
      return report
    }
    for (const bot of report.bots) {
      if (seen.has(bot.role) && seen.get(bot.role) !== bot.id) {
        throw Error('引导期间机器人身份发生变更，已停止绑定。')
      }
      if (bot.status === 'missing') continue
      if (bot.status !== 'ready') throw Error(bot.name + ' 名称重复、暂停或身份异常。')
      if (first) throw Error('已有未绑定的同名机器人 ' + bot.name +
        '。请换用新前缀，或在核实所有岗位身份后将原命令中的 --setup 换为 --bots --wait。')
      seen.set(bot.role, bot.id)
    }
    if (report.ready) return report
    if (first) {
      log('准备 ' + plan.group + '。新群默认回复人是 ' + plan.newGroupReply + '，已有群保留原设置。')
      log('请在 Orca 核对本机、名称与 Agent，逐个确认 Create bot。Ctrl+C 可退出。')
      log('已有创建卡片请先处理，勿重复新建。')
      first = false
    }
    const next = plan.bots.find(bot => !seen.has(bot.role))
    if (next.role !== last) {
      last = next.role
      log('[' + (seen.size + 1) + '/' + plan.bots.length + '] ' + next.name + '\n' + next.purpose)
      if (!manual) {
        // Lock only while interacting with the window. Do not hold a lock while
        // waiting for an owner, including when the CLI is interrupted.
        lock(() => {
          try { prepare(next) }
          catch (err) {
            manual = true
            log(err.message)
            log('请核对已打开的表单。若未打开，选择 Orca → Bots → + → New bot → Start from scratch，按上方信息创建。')
          }
        })
      }
    }
    await wait()
  }
}
