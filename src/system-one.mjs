// Only an advisory probability leaves this adapter. No vote, threshold or
// transition belongs here. See https://docs.system-one.dev/en/docs/api.
const endpoint = 'https://system-one.dev/v1/systemone'
const maxBytes = 64 * 1024
const flags = ['binary','highRiskPath','largeChange','explicitHuman','checksPassed','manualMode']
const plain = value => value !== null && typeof value === 'object' &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value))
const modelId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)

let capturedKey
// Call once, at CLI startup, before spawning Git, agents or project checks.
export function captureSystemOneKey() {
  capturedKey = process.env.SYSTEM_ONE_API_KEY ?? ''
  delete process.env.SYSTEM_ONE_API_KEY
}

export function approvalPolicy(config = {}) {
  if (!plain(config)) throw Error('配置必须是普通对象')
  if (!Object.hasOwn(config,'approval')) return null
  const policy = config.approval
  if (!plain(policy) || Object.keys(policy).some(key => !['provider','model','auto'].includes(key)) ||
      !Object.hasOwn(policy,'provider') || policy.provider !== 'systemOne' ||
      !Object.hasOwn(policy,'model') || !modelId(policy.model) ||
      (Object.hasOwn(policy,'auto') && typeof policy.auto !== 'boolean'))
    throw Error('approval 需要 provider 为 systemOne、有效的 model 和可选的布尔值 auto')
  return {provider:'systemOne',model:policy.model,auto:Object.hasOwn(policy,'auto') && policy.auto}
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
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
}

export async function systemOneAdvice(policy,summary) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env)
    throw Error('工厂工作进程无权请求审批建议')
  const {model} = approvalPolicy({approval:policy})
  const state = riskSummary(summary)
  const key = capturedKey ?? process.env.SYSTEM_ONE_API_KEY
  if (!key || !/^[!-~]+$/.test(key)) throw Error('请设置有效的 SYSTEM_ONE_API_KEY')
  try {
    const response = await fetch(endpoint,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json',authorization:'Bearer ' + key},
      body:JSON.stringify({
        model,state,
        questions:{escalate:{type:'noul',instructions:
          'Does the change warrant additional specialist review beyond routine human approval? ' +
          'Consider file count, changed lines, unknown binary size and flagged risks. ' +
          'Manual mode alone is not evidence of elevated risk.'}}
      })
    })
    const data = await boundedJSON(response)
    const answer = data?.answers?.escalate
    if (!modelId(data?.model) || data.model.includes(key) || answer?.type !== 'noul' ||
        !Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1)
      throw Error()
    return {model:data.model,probability:answer.noul}
  } catch {
    // The server body and transport diagnostics may contain sensitive data.
    throw Error('System One 暂不可用或响应无效')
  }
}
