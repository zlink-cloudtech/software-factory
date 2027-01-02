import { roleFor } from '../contract.mjs'
import { abortIfNeeded, ensure } from '../core/errors.mjs'
import { modelChoices, modelId, selectModel } from '../core/models.mjs'
import { readConfig } from '../local/config.mjs'
import { localConfigPath } from './config.mjs'

export function routeId(options) {
  if (typeof options?.provider !== 'string' || typeof options.model !== 'string' || options.provider.includes('/')) return
  const id = options.provider + '/' + options.model
  if (modelId(id)) return id
}

export function agentOptions(id) {
  const split = id.indexOf('/')
  return { provider: id.slice(0, split), model: id.slice(split + 1) }
}

// DSH catalog lookups do not take an AbortSignal. Release the run lock
// promptly even if the adapter never returns its catalog.
async function inCatalog(llm, { provider, model }, signal) {
  const { promise, resolve } = Promise.withResolvers()
  const cancel = () => resolve(false)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    abortIfNeeded(signal)
    const found = await Promise.race([llm.isModelInCatalog(provider, model), promise])
    abortIfNeeded(signal)
    return found
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

// Only trusted user settings can override a model. Neither prompts nor
// task results participate in routing. Catalog failures are host errors.
export async function resolveModel(ctx, parent, stage, signal) {
  const role = roleFor(stage)
  const session = routeId(parent.model.current())
  ensure(session, 'MODEL_UNAVAILABLE')
  const choices = modelChoices(role, readConfig(), readConfig(localConfigPath()), session)
  const selected = await selectModel(choices, async id => {
    abortIfNeeded(signal)
    const options = agentOptions(id)
    if (!ctx.llm.listProviders().some(p => p.id === options.provider)) return 'PROVIDER_NOT_FOUND'
    try {
      if (!await inCatalog(ctx.llm, options, signal)) return 'MODEL_NOT_FOUND'
      await ctx.llm.resolveCallConfig(options, signal)
    } catch (error) {
      if (error.code === 'UNKNOWN_MODEL') return 'MODEL_NOT_FOUND'
      if (error.code === 'NO_ADAPTER') return 'PROVIDER_NOT_FOUND'
      throw error
    }
    return null
  })
  return { agent: 'dsh', role, ...selected }
}

// Session IDs are allocated by Factory for a single activation. An LLM
// request confirms the route, including any user selection made in DSH.
export const observing = new Map()
