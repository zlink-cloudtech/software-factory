// Optional, read-only Prometheus summary for the local board. The server alone
// sends one fixed instant query. Clients never supply a URL, an expression or
// any parameter, and nothing from the remote response is returned except one
// sanitized non-negative integer.
//
// src/telemetry.mjs exports the histogram `factory.stage.duration` (unit `ms`)
// from resource `service.name=software-factory`. Prometheus OTLP ingestion with
// the default suffix translation stores its count as
// `factory_stage_duration_milliseconds_count` and maps `service.name` to `job`.
// The exporter sends DELTA points, so the backend must convert them to
// cumulative (for example `--enable-feature=otlp-deltatocumulative`).
// The series carry no project label, so the total covers every project that
// exports to the same Prometheus backend.

const LOOPBACK = new Set(['localhost','127.0.0.1','[::1]'])
export const QUERY = 'sum(increase(factory_stage_duration_milliseconds_count{job="software-factory"}[48h]))'
const MAX_BYTES = 64 * 1024
const CACHE_MS = 30000

// Plain http only for loopback; userinfo, query and fragment are rejected so
// nothing secret rides in the URL. An invalid value disables the feature.
export function queryUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let url
  try { url = new URL(raw.trim()) } catch { return null }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return null
  if (url.username || url.password || url.search || url.hash) return null
  const target = new URL(url.href.replace(/\/+$/,'') + '/api/v1/query')
  target.searchParams.set('query',QUERY)
  return target.href
}

async function readLimited(res,limit) {
  const declared = Number(res.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > limit) throw Error('too large')
  const reader = res.body?.getReader?.()
  if (!reader) throw Error('no body')
  const chunks = []
  let size = 0
  for (;;) {
    const {done,value} = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) { reader.cancel().catch(() => {}); throw Error('too large') }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// Accepts only a well-formed vector with at most one sample. An empty vector
// means the backend holds no matching samples in the window.
export function sampleCount(body) {
  const data = JSON.parse(body)
  if (data?.status !== 'success' || data.data?.resultType !== 'vector') return null
  const result = data.data.result
  if (!Array.isArray(result) || result.length > 1) return null
  if (!result.length) return 0
  const value = result[0]?.value
  if (!Array.isArray(value) || typeof value[1] !== 'string') return null
  const n = Number(value[1])
  if (!Number.isFinite(n) || n < 0) return null
  const rounded = Math.round(n)
  return Number.isSafeInteger(rounded) ? rounded : null
}

// Returns null when unconfigured. read() never throws or rejects; it resolves
// to {status:'ok',samples} or {status:'unavailable'}. Results are cached and
// concurrent reads share one request so polling clients cannot amplify load.
export function prometheus(raw, options = {}) {
  const url = queryUrl(raw)
  const doFetch = options.fetch ?? globalThis.fetch
  if (!url || typeof doFetch !== 'function') return null
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.min(10000,Math.max(10,options.timeoutMs)) : 2000
  const cacheMs = Number.isFinite(options.cacheMs) ? Math.max(0,options.cacheMs) : CACHE_MS
  const clock = typeof options.now === 'function' ? options.now : Date.now
  let cached = null, inflight = null

  async function query() {
    let timer
    const controller = new AbortController()
    try {
      const deadline = new Promise((_,reject) => {
        timer = setTimeout(() => { controller.abort(); reject(Error('timeout')) },timeoutMs)
      })
      const request = (async () => {
        const res = await doFetch(url,{method:'GET',redirect:'manual',credentials:'omit',
          headers:{accept:'application/json'},signal:controller.signal})
        if (res?.status !== 200) {
          try { await res?.body?.cancel?.() } catch {}
          return null
        }
        return sampleCount(await readLimited(res,MAX_BYTES))
      })()
      request.catch(() => {})
      const samples = await Promise.race([request,deadline])
      return Number.isSafeInteger(samples) && samples >= 0 ? {status:'ok',samples} : {status:'unavailable'}
    } catch {
      return {status:'unavailable'}
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  function read() {
    if (cached && clock() - cached.at < cacheMs) return Promise.resolve(cached.value)
    inflight ??= query().then(value => {
      cached = {at:clock(),value}
      return value
    },() => ({status:'unavailable'})).finally(() => { inflight = null })
    return inflight
  }

  return {read}
}
