// Only an advisory probability leaves this module. No vote, threshold or
// transition belongs here. Only the transport receives credentials.
import {approvalAdapters,getApprovalAdapter} from './adapters/approval/registry.mjs'

const maxBytes = 64 * 1024
const flags = ['binary','highRiskPath','largeChange','explicitHuman','checksPassed','manualMode']
const plain = value => value !== null && typeof value === 'object' &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value))
const modelId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)

export const approvalKeyNames = Object.freeze(Object.values(approvalAdapters).map(adapter => adapter.keyEnv))
export const approvalKeyName = provider => getApprovalAdapter(provider).keyEnv
const isApprovalKey = name => approvalKeyNames.includes(name.toUpperCase())

export function withoutApprovalKeys(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !isApprovalKey(name)))
}

let capturedKeys
function credentials() {
  if (capturedKeys) return capturedKeys
  // Keep case variants for redaction, but only authenticate using keyEnv.
  const names = new Set([...approvalKeyNames,...Object.keys(process.env).filter(isApprovalKey)])
  return Object.fromEntries(Array.from(names,name => [name,process.env[name]]))
}

// Snapshot even missing keys before Git, agents or checks can inherit them.
// Never fall back to a different provider or a later environment change.
export function captureApprovalKeys() {
  capturedKeys = credentials()
  for (const name of Object.keys(process.env)) if (isApprovalKey(name)) delete process.env[name]
}

// A provider's display name may include spaces and version annotations.
// Reject obvious credential formats even when the value isn't a local key.
const credentialText = /\b(?:bearer\s+\S|sk[-_][a-z0-9_-]{16,}|(?:api[-_ ]?key|authorization|token|secret)\s*[:=])/i
function safeModel(value,keys) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && value === value.trim() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) &&
    !credentialText.test(value) && !Object.values(keys).some(key => key && value.includes(key))
}

export const isSafeApprovalModel = value => safeModel(value,credentials())

export function approvalPolicy(config = {}) {
  if (!plain(config)) throw Error('配置必须是普通对象')
  if (!Object.hasOwn(config,'approval')) return null
  const policy = config.approval
  if (!plain(policy) || Object.keys(policy).some(key => !['provider','model','auto'].includes(key)) ||
      !Object.hasOwn(policy,'provider') || !Object.hasOwn(policy,'model'))
    throw Error('approval 仅接受 provider、model 和可选的 auto')
  const {provider,model} = policy
  const auto = Object.hasOwn(policy,'auto') ? policy.auto : false
  if (typeof provider !== 'string' || !Object.hasOwn(approvalAdapters,provider) ||
      !modelId(model) || !isSafeApprovalModel(model) || typeof auto !== 'boolean')
    throw Error('approval 需要已注册的 provider、有效的 model 和可选的布尔值 auto')
  return {provider,model,auto}
}

// Construct a fresh payload of numeric counts and boolean indicators. Never
// serialize a ticket, a path, a diff, a prompt or free-form review notes.
function riskSummary(summary) {
  if (!plain(summary) || Object.keys(summary).length !== flags.length + 2 ||
      !['lines','files',...flags].every(k => Object.hasOwn(summary,k)))
    throw Error('审批摘要字段无效')
  const {lines,files} = summary
  const state = {lines,files,...Object.fromEntries(flags.map(k => [k,summary[k]]))}
  if (!Number.isSafeInteger(files) || files < 1 ||
      (lines !== null && (!Number.isSafeInteger(lines) || lines < 0)) ||
      flags.some(k => typeof state[k] !== 'boolean') || state.binary !== (lines === null))
    throw Error('审批摘要值无效')
  return state
}

async function boundedJSON(response) {
  if (response.status !== 200 || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw Error()
  }
  const chunks = []
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.byteLength
    if (size > maxBytes) throw Error()
    chunks.push(bytes)
  }
  const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  if (!plain(data)) throw Error()
  return data
}

export class ApprovalUnavailable extends Error {}

export async function approvalAdvice(policy,summary) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env)
    throw Error('工厂工作进程无权请求审批建议')
  const {provider,model} = approvalPolicy({approval:policy})
  const adapter = getApprovalAdapter(provider)
  const state = riskSummary(summary)
  const keys = credentials()
  const key = keys[adapter.keyEnv]
  if (!key || !/^[!-~]+$/.test(key)) throw Error('请设置有效的 ' + adapter.keyEnv)
  try {
    const response = await fetch(adapter.endpoint,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json',authorization:'Bearer ' + key},
      body:JSON.stringify(adapter.build(model,state))
    })
    const {model:actual,probability} = adapter.parse(await boundedJSON(response))
    if (!safeModel(actual,keys) || !Number.isFinite(probability) || probability < 0 || probability > 1)
      throw Error()
    return {model:actual,probability}
  } catch {
    // Neither transport diagnostics nor a provider's response are safe to log.
    throw new ApprovalUnavailable('审批建议服务暂不可用或响应无效')
  }
}
