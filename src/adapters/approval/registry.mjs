// Registry of approval advice providers. Add a provider by writing an adapter
// module and registering it here explicitly; there is no dynamic loading,
// user-supplied path or configurable URL.
import * as systemOne from './system-one.mjs'
import * as decisionsApi from './decisions-api.mjs'

// Validate source-controlled registrations at startup. A provider cannot
// accidentally redirect another provider's credential to its own endpoint.
export function createApprovalRegistry(entries) {
  const registry = Object.create(null)
  const keys = new Set()
  for (const [name, adapter] of entries) {
    const {endpoint, keyEnv, build, parse} = adapter
    const url = new URL(endpoint)
    if (typeof name !== 'string' || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(name) || name in Object.prototype ||
        Object.hasOwn(registry,name) || typeof endpoint !== 'string' ||
        url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        typeof keyEnv !== 'string' || !/^[A-Z][A-Z0-9_]*_API_KEY$/.test(keyEnv) ||
        keys.has(keyEnv) || typeof build !== 'function' || typeof parse !== 'function')
      throw Error('Invalid approval adapter registration')
    keys.add(keyEnv)
    registry[name] = Object.freeze({endpoint,keyEnv,build,parse})
  }
  return Object.freeze(registry)
}

export const approvalAdapters = createApprovalRegistry([
  ['systemOne', systemOne],
  ['decisionsApi', decisionsApi]
])

// Only exact registered string keys are accepted. Inherited names such as
// __proto__ or constructor never resolve.
export function getApprovalAdapter(provider) {
  if (typeof provider !== 'string' || !Object.hasOwn(approvalAdapters, provider)) {
    throw Error('未知的审批建议提供方')
  }
  return approvalAdapters[provider]
}
