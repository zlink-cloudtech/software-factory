import { observing } from './models.mjs'
import { codeOf, ensure } from '../core/errors.mjs'
import { roleNames, validateConfig } from '../core/models.mjs'
import { digest } from '../identity.mjs'
import { readConfig, updateConfig } from '../local/config.mjs'
import { localConfigPath } from './config.mjs'

export const name = 'software-factory-settings'
export const inject = ['connection']

const revision = config => digest(JSON.stringify(config))

// DSH's exact Fetch routes admit only the authenticated owner. The global
// values are read-only here. A stale browser cannot replace a newer override.
export async function settings(request) {
  const headers = { 'cache-control': 'no-store' }
  try {
    const file = localConfigPath()
    const global = readConfig()
    let local
    if (request.method === 'POST') {
      ensure(request.headers.get('content-type') === 'application/json')
      const body = await request.json()
      const next = validateConfig(body?.local, true)
      local = updateConfig(current => {
        ensure(body.revision === revision(current), 'STALE')
        return next
      }, file)
    } else local = readConfig(file)
    return Response.json({ global, local, roles: roleNames, revision: revision(local) }, { headers })
  } catch (error) {
    const code = codeOf(error, 'CONFIG_INVALID')
    return Response.json({ code }, { headers, status: code === 'STALE' ? 409 : 400 })
  }
}

export function apply(ctx) {
  ctx.on('llm/stream', (options, next) => {
    if (!options.purpose) observing.get(options.sessionId)?.(options)
    return next()
  })
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/software-factory/models', methods: ['GET', 'POST'], requestBody: 'buffered', fetch: settings
  }), 'software-factory: model settings')
}
