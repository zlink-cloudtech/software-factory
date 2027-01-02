import { ensure } from '../core/errors.mjs'
import { modelChoices, modelId, roleNames } from '../core/models.mjs'
import { readConfig, updateConfig } from '../local/config.mjs'
import { localConfigPath } from '../dsh/config.mjs'

export function configCommand(args) {
  const [action = 'show', key, value] = args
  if (action === 'show') {
    ensure(args.length <= 1 || (args.length === 3 && key === '--agent' && value === 'dsh'))
    const config = readConfig()
    if (!key) return { ok: true, config }
    const local = readConfig(localConfigPath())
    const models = roleNames.map(role => ({
      role, global: config.roles[role]?.model ?? null, local: local.roles[role]?.model ?? null,
      ...modelChoices(role, config, local)[0]
    }))
    return { ok: true, agent: value, models, verification: 'live-host-required' }
  }
  const role = roleNames.find(name => key === 'roles.' + name + '.model')
  ensure(role && ['set', 'get', 'unset'].includes(action))
  ensure(action === 'set' ? args.length === 3 && modelId(value) : args.length === 2)
  const config = action === 'get' ? readConfig() : updateConfig(current => {
    if (action === 'set') current.roles[role] = { model: value }
    else delete current.roles[role]
    return current
  })
  return { ok: true, key, value: config.roles[role]?.model ?? null }
}

export function formatConfig(result) {
  if (result.key) return result.key + ' = ' + (result.value ?? '未设置')
  if (result.config) return JSON.stringify(result.config, null, 2)
  return [
    '岗位  全局  DSH Web  预计模型  来源',
    ...result.models.map(row => [row.role, row.global ?? '—', row.local ?? '—', row.model, row.source].join('  ')),
    '实际匹配由在线宿主在派发时核实。'
  ].join('\n')
}
