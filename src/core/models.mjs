import { roles } from '../contract.mjs'
import { ensure } from './errors.mjs'

export const sessionModel = '<session>'
export const roleNames = Object.keys(roles)

// Only the first slash separates provider and model. Some adapters use a
// qualified model ID (e.g. @cf/openai/gpt-oss-20b or ~anthropic/claude-sonnet-latest).
export function modelId(value) {
  return typeof value === 'string' && value.length <= 256 &&
    /^[\w.-]+\/[\w.@~-][\w.:@~+/-]*$/.test(value)
}

export function validateConfig(config, local = false) {
  ensure(config?.version === 1 && Object.keys(config).length === 2 &&
    config.roles && typeof config.roles === 'object' && !Array.isArray(config.roles), 'CONFIG_INVALID')
  for (const [role, entry] of Object.entries(config.roles)) {
    ensure(roleNames.includes(role) && entry && Object.keys(entry).length === 1 &&
      (modelId(entry.model) || (local && entry.model === sessionModel)), 'CONFIG_INVALID')
  }
  return config
}

export function modelChoices(role, global, local, session = sessionModel) {
  const override = local?.roles[role]?.model
  const shared = global.roles[role]?.model
  const choices = []
  if (override && override !== sessionModel) choices.push({ source: 'agent', model: override })
  if (shared && override !== sessionModel) choices.push({ source: 'global', model: shared })
  choices.push({ source: 'session', model: session })
  return choices
}

export async function selectModel(choices, match) {
  const attempts = []
  for (const choice of choices) {
    const reason = choice.source === 'session' ? null : await match(choice.model)
    attempts.push({ ...choice, reason })
    if (!reason) return {
      requestedModel: choices[0].model, requestedSource: choices[0].source,
      resolvedModel: choice.model, resolvedSource: choice.source,
      fallback: attempts.length > 1, attempts
    }
  }
}

export function describeModel(row) {
  const path = row.attempts.map(({ source, model, reason }) =>
    source + ' ' + model + (reason ? ' (' + reason + ')' : '')).join(' → ')
  return [row.role, row.task, row.fallback && '模型降级', path,
    row.actualModel && '实际 ' + row.actualModel].filter(Boolean).join('  ')
}
