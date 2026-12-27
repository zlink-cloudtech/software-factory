import * as fs from 'node:fs'
import { storage } from './storage.mjs'
import path from 'node:path'

const stages = new Set(['spec','clarify','tech','spec-fix','spec-check','build','review','repair',
  'check','integration-check','issue','spec-gate','integrate'])
const counters = ['inputTokens','outputTokens','cachedInputTokens','steps']
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/
const validId = /^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i

// As in retro, only inspect real attempt directories for known tickets.
function* evidence(root,tickets) {
  let runs
  try {
    runs = typeof root === 'string' ? storage(root).dir : root.dir
    if (!fs.lstatSync(runs).isDirectory()) return
    for (const part of ['runs']) {
      runs = path.join(runs,part)
      if (!fs.lstatSync(runs).isDirectory()) return
    }
  } catch { return }
  for (const id of new Set(tickets.map(t => t?.id))) {
    if (typeof id !== 'string' || !validId.test(id)) continue
    const base = path.join(runs,id)
    let attempts
    try {
      if (!fs.lstatSync(base).isDirectory()) continue
      attempts = fs.readdirSync(base,{withFileTypes:true})
    } catch { continue }
    for (const dir of attempts) {
      if (!dir.isDirectory() || !/^[1-9]\d*$/.test(dir.name)) continue
      const file = path.join(base,dir.name,'metrics.jsonl')
      let raw
      try {
        const stat = fs.lstatSync(file)
        if (!stat.isFile() || stat.size > (8 << 20)) continue
        raw = fs.readFileSync(file,{encoding:'utf8',flag:fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW})
      } catch { continue }
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try { yield JSON.parse(line) } catch { /* Skip a malformed or unfinished line. */ }
      }
    }
  }
}

function bucket() {
  const usage = Object.fromEntries(counters.map(name => [name,{total:null,coverage:0}]))
  return {durations:[],failures:0,usage}
}

function summarize(from,to,groups) {
  const result = {}
  for (const [stage,{durations,failures,usage}] of Object.entries(groups)) {
    durations.sort((a,b) => a-b)
    const samples = durations.length
    const durationMs = durations.reduce((sum,ms) => sum + ms,0)
    const p95Ms = durations[Math.ceil(samples * 0.95)-1]
    result[stage] = {samples,failures,durationMs,p95Ms,usage}
  }
  return {from:new Date(from).toISOString(),to:new Date(to).toISOString(),stages:result}
}

export function metrics(root,tickets,options) {
  if ((typeof root !== 'string' && !root?.dir) || !root || !Array.isArray(tickets)) throw TypeError('请提供项目路径和工单数组')
  return metricsForProjects([{store:root,tickets}],options)
}

export function metricsForProjects(projects,{hours=48,now=Date.now()}={}) {
  if (!Number.isFinite(hours) || hours <= 0 || !Number.isSafeInteger(now)) throw RangeError('无效的统计窗口')
  const span = hours * 3600000, split = now - span, start = split - span
  const current = {}, previous = {}
  for (const {store,tickets} of projects) for (const row of evidence(store,tickets)) {
    if (!stages.has(row?.stage) || typeof row.ok !== 'boolean' ||
        !Number.isFinite(row.durationMs) || row.durationMs < 0 || row.durationMs > Number.MAX_SAFE_INTEGER ||
        typeof row.at !== 'string' || !timestamp.test(row.at)) continue
    const at = Date.parse(row.at)
    if (!(at > start && at <= now)) continue
    const groups = at > split ? current : previous
    const group = groups[row.stage] ??= bucket()
    group.durations.push(row.durationMs)
    if (!row.ok) group.failures++
    for (const name of counters) {
      const value = row.usage?.[name]
      if (!Number.isSafeInteger(value) || value < 0) continue
      const stat = group.usage[name]
      stat.total = (stat.total ?? 0) + value
      stat.coverage++
    }
  }
  return {hours,current:summarize(split,now,current),previous:summarize(start,split,previous)}
}
