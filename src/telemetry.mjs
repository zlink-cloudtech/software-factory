// OTLP/HTTP JSON exporter for factory stage telemetry (metrics, traces, logs).
// Zero dependencies. Disabled unless an endpoint is configured, so the default
// never touches the network. Only fixed, whitelisted dimensions leave the
// process: no prompts, bodies, titles, paths, ids from callers or credentials.

import { randomBytes } from 'node:crypto'

const PIPELINES = new Set(['planning','development','delivery'])
const AGENTS = new Set(['codex','dsh','orca'])
const STAGES = new Set([
  // engine stages (see src/metrics.mjs)
  'spec','clarify','tech','spec-fix','spec-check','build','review','repair',
  'check','integration-check','issue','spec-gate','integrate',
  // orchestration stages
  'scan','claim','dispatch','verify','heartbeat','publish','merge','gate','queue',
  'decision','knowledge','tool',
])
// Error codes collapse to fixed categories; free text never passes through.
const ERROR_CODES = new Set(['timeout','aborted','exit','spawn','network','rate_limit',
  'auth','invalid_output','conflict','gate_failed','cancelled','not_found','internal'])
const ERRNO = {ETIMEDOUT:'timeout',ABORT_ERR:'aborted',ECONNREFUSED:'network',
  ECONNRESET:'network',ENOTFOUND:'network',EAI_AGAIN:'network',EPIPE:'network',
  ENOENT:'not_found',EACCES:'auth',EPERM:'auth'}
const COUNTERS = [
  ['inputTokens','factory.usage.input_tokens','{token}'],
  ['outputTokens','factory.usage.output_tokens','{token}'],
  ['cachedInputTokens','factory.usage.cached_input_tokens','{token}'],
  ['steps','factory.usage.steps','{step}'],
]
const BOUNDS = [10,50,100,250,500,1000,2500,5000,10000,30000,60000,300000,900000,3600000]
const SIGNALS = ['metrics','traces','logs']
const RETRYABLE = new Set([408,429,502,503,504])
const SCOPE = {name:'software-factory.telemetry',version:'1'}
const RESOURCE = {attributes:[{key:'service.name',value:{stringValue:'software-factory'}}]}
const LOOPBACK = new Set(['localhost','127.0.0.1','[::1]'])

const clamp = (v,lo,hi,def) => Number.isFinite(v) ? Math.min(hi,Math.max(lo,Math.floor(v))) : def
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : undefined
const amount = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
const hexId = (v,len) => typeof v === 'string' && v.length === len && /^[0-9a-f]+$/.test(v) && /[^0]/.test(v) ? v : undefined
const pick = (set,v) => typeof v === 'string' && set.has(v) ? v : 'other'
const nano = ms => (BigInt(Math.round(ms * 1000)) * 1000n).toString()
const str = (key,value) => ({key,value:{stringValue:value}})
const int = (key,value) => ({key,value:{intValue:String(Math.round(value))}})

function errorCode(v) {
  if (typeof v !== 'string') return undefined
  if (ERROR_CODES.has(v)) return v
  return ERRNO[v] ?? 'other'
}

// Returns {metrics,traces,logs} URLs or null. Plain http only for loopback;
// userinfo, query and fragment are rejected so nothing secret rides in the URL.
export function endpoints(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let url
  try { url = new URL(raw.trim()) } catch { return null }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return null
  if (url.username || url.password || url.search || url.hash) return null
  const base = url.href.replace(/\/+$/,'')
  return Object.fromEntries(SIGNALS.map(s => [s,`${base}/v1/${s}`]))
}

function sanitize(input,now) {
  const usage = input.usage && typeof input.usage === 'object' ? input.usage : {}
  const event = {
    pipeline:pick(PIPELINES,input.pipeline),
    stage:pick(STAGES,input.stage),
    agent:pick(AGENTS,input.agent),
    ok:typeof input.ok === 'boolean' ? input.ok : undefined,
    errorCode:errorCode(input.errorCode),
    durationMs:amount(input.durationMs),
    waitMs:amount(input.waitMs),
    depth:count(input.depth),
    usage:{},
    traceId:hexId(input.traceId,32) ?? randomBytes(16).toString('hex'),
    spanId:hexId(input.spanId,16) ?? randomBytes(8).toString('hex'),
    parentSpanId:hexId(input.parentSpanId,16),
    end:now,
  }
  for (const [name] of COUNTERS) {
    const v = count(usage[name])
    if (v !== undefined) event.usage[name] = v
  }
  return event
}

function dimensions(e) {
  const attrs = [str('factory.pipeline',e.pipeline),str('factory.stage',e.stage),str('factory.agent',e.agent)]
  if (e.ok !== undefined) attrs.push({key:'factory.ok',value:{boolValue:e.ok}})
  if (e.errorCode) attrs.push(str('error.type',e.errorCode))
  return attrs
}

function tracesBody(events) {
  const spans = events.map(e => {
    const attributes = dimensions(e)
    for (const [name] of COUNTERS) if (name in e.usage) attributes.push(int(`factory.usage.${name}`,e.usage[name]))
    if (e.waitMs !== undefined) attributes.push(int('factory.wait_ms',e.waitMs))
    if (e.depth !== undefined) attributes.push(int('factory.queue.depth',e.depth))
    const span = {traceId:e.traceId,spanId:e.spanId,name:`factory.${e.stage}`,kind:1,
      startTimeUnixNano:nano(e.end - (e.durationMs ?? 0)),endTimeUnixNano:nano(e.end),attributes,
      status:e.ok === undefined ? {code:0} : e.ok ? {code:1} : {code:2}}
    if (e.parentSpanId) span.parentSpanId = e.parentSpanId
    return span
  })
  return {resourceSpans:[{resource:RESOURCE,scopeSpans:[{scope:SCOPE,spans}]}]}
}

function logsBody(events) {
  const logRecords = events.map(e => {
    const failed = e.ok === false
    const attributes = dimensions(e)
    if (e.durationMs !== undefined) attributes.push(int('factory.duration_ms',e.durationMs))
    return {timeUnixNano:nano(e.end),observedTimeUnixNano:nano(e.end),
      severityNumber:failed ? 17 : 9,severityText:failed ? 'ERROR' : 'INFO',
      body:{stringValue:failed ? 'factory.stage.failed' : 'factory.stage.completed'},
      attributes,traceId:e.traceId,spanId:e.spanId}
  })
  return {resourceLogs:[{resource:RESOURCE,scopeLogs:[{scope:SCOPE,logRecords}]}]}
}

function histogram(values,attributes,start,end) {
  const bucketCounts = new Array(BOUNDS.length + 1).fill(0)
  for (const v of values) {
    const i = BOUNDS.findIndex(b => v <= b)
    bucketCounts[i < 0 ? BOUNDS.length : i]++
  }
  return {attributes,startTimeUnixNano:nano(start),timeUnixNano:nano(end),count:String(values.length),
    sum:values.reduce((a,b) => a + b,0),bucketCounts:bucketCounts.map(String),explicitBounds:BOUNDS,
    min:Math.min(...values),max:Math.max(...values)}
}

// Aggregates the batch per dimension set as DELTA points. A counter that no
// event in a group reported is omitted, never sent as 0.
function metricsBody(events,start,end) {
  const groups = new Map()
  for (const e of events) {
    const attributes = dimensions(e)
    const key = JSON.stringify(attributes)
    if (!groups.has(key)) groups.set(key,{attributes,events:[]})
    groups.get(key).events.push(e)
  }
  const sum = (name,unit,points) => points.length && {name,unit,
    sum:{aggregationTemporality:1,isMonotonic:true,dataPoints:points}}
  const point = (attributes,value) => ({attributes,startTimeUnixNano:nano(start),timeUnixNano:nano(end),asInt:String(value)})
  const list = [...groups.values()]
  const metrics = [
    sum('factory.stage.runs','{run}',list.map(g => point(g.attributes,g.events.length))),
    ...COUNTERS.map(([field,name,unit]) => sum(name,unit,list.flatMap(g => {
      const known = g.events.filter(e => field in e.usage)
      return known.length ? [point(g.attributes,known.reduce((a,e) => a + e.usage[field],0))] : []
    }))),
  ]
  for (const [field,name] of [['durationMs','factory.stage.duration'],['waitMs','factory.queue.wait']]) {
    const points = list.flatMap(g => {
      const values = g.events.map(e => e[field]).filter(v => v !== undefined)
      return values.length ? [histogram(values,g.attributes,start,end)] : []
    })
    if (points.length) metrics.push({name,unit:'ms',histogram:{aggregationTemporality:1,dataPoints:points}})
  }
  const depth = list.flatMap(g => {
    const last = g.events.findLast(e => e.depth !== undefined)
    return last ? [{attributes:g.attributes,timeUnixNano:nano(last.end),asInt:String(last.depth)}] : []
  })
  if (depth.length) metrics.push({name:'factory.queue.depth',unit:'{item}',gauge:{dataPoints:depth}})
  return {resourceMetrics:[{resource:RESOURCE,scopeMetrics:[{scope:SCOPE,metrics:metrics.filter(Boolean)}]}]}
}

const BUILD = {metrics:metricsBody,traces:tracesBody,logs:logsBody}

export function telemetry(options = {}) {
  let urls = null, doFetch, timeoutMs, retries, maxQueue, batchSize, backoffMs, clock
  try {
    const env = options.env ?? process.env
    const disabled = String(env.OTEL_SDK_DISABLED ?? '').toLowerCase() === 'true'
    urls = disabled ? null : endpoints(options.endpoint ?? env.OTEL_EXPORTER_OTLP_ENDPOINT)
    doFetch = options.fetch ?? globalThis.fetch
    if (typeof doFetch !== 'function') urls = null
    timeoutMs = clamp(options.timeoutMs,50,10000,2000)
    retries = clamp(options.retries,0,3,2)
    maxQueue = clamp(options.maxQueue,1,10000,1000)
    batchSize = clamp(options.batchSize,1,maxQueue,Math.min(256,maxQueue))
    backoffMs = clamp(options.backoffMs,0,1000,100)
    clock = typeof options.now === 'function' ? options.now : Date.now
  } catch { urls = null }

  const queues = {metrics:[],traces:[],logs:[]}
  const state = {dropped:0,last:{metrics:null,traces:null,logs:null}}
  let inflight = null

  function enqueue(signal,items,front) {
    const q = queues[signal]
    if (front) q.unshift(...items); else q.push(...items)
    const over = q.length - maxQueue
    if (over > 0) {
      // Drop the oldest so recent evidence survives an outage.
      q.splice(0,over)
      state.dropped += over
    }
  }

  // Returns 'ok', 'retry' (keep for the next flush) or 'drop' (permanent
  // client error; discard so it never blocks later batches).
  async function post(url,body) {
    for (let attempt = 0; ; attempt++) {
      let status = 0, timer
      try {
        const signal = AbortSignal.timeout(timeoutMs)
        const timeout = new Promise((_,reject) => {
          timer = setTimeout(() => reject(new Error('timeout')),timeoutMs + 50)
        })
        const res = await Promise.race([doFetch(url,{method:'POST',
          headers:{'content-type':'application/json'},body,signal}),timeout])
        status = Number(res?.status) || 0
        try { await res?.body?.cancel?.() } catch {}
        if (status >= 200 && status < 300) return 'ok'
      } catch {} finally { clearTimeout(timer) }
      if (status && !RETRYABLE.has(status)) return 'drop'
      if (attempt >= retries) return 'retry'
      if (backoffMs) await new Promise(r => setTimeout(r,backoffMs * 2 ** attempt))
    }
  }

  async function send(signal) {
    const q = queues[signal]
    let ok = true
    while (q.length) {
      const batch = q.splice(0,batchSize)
      const end = clock()
      const start = state.last[signal] ?? Math.min(...batch.map(e => e.end - (e.durationMs ?? 0)))
      let body
      try { body = JSON.stringify(BUILD[signal](batch,start,end)) } catch { state.dropped += batch.length; continue }
      const outcome = await post(urls[signal],body)
      if (outcome === 'ok') {
        state.last[signal] = end
      } else if (outcome === 'retry') {
        enqueue(signal,batch,true)
        ok = false
        break
      } else {
        state.dropped += batch.length
        ok = false
      }
    }
    return ok
  }

  async function drain() {
    const results = await Promise.all(SIGNALS.map(s => send(s).catch(() => false)))
    return results.every(Boolean)
  }

  function flush() {
    if (!urls) return Promise.resolve({ok:true,pending:0,dropped:state.dropped})
    const run = (inflight ?? Promise.resolve()).then(drain,drain)
    inflight = run
    run.finally(() => { if (inflight === run) inflight = null })
    return run.then(ok => ({ok,pending:Math.max(...SIGNALS.map(s => queues[s].length)),dropped:state.dropped}),
      () => ({ok:false,pending:0,dropped:state.dropped}))
  }

  function record(input) {
    if (!urls) return
    try {
      if (!input || typeof input !== 'object') return
      const event = sanitize(input,clock())
      for (const s of SIGNALS) enqueue(s,[event],false)
      // Background flush once a batch is ready; never awaited, never throws.
      if (!inflight && queues.traces.length >= batchSize) flush()
    } catch {}
  }

  return {record,flush}
}
