// The room log is observational. Nothing here creates a ticket or decides a gate.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { join, resolve } from 'node:path'
import { ROLES } from './contract.mjs'

const planning = new Map([
  ['spec',['spec','tech']], ['clarify',['spec','tech']], ['spec-check',['review']], ['spec-fix',['repair']]
])
const unrelated = new Set(['events.jsonl','metrics.jsonl','workspaces.jsonl'])
const states = new Set(['answered','failed','unknown'])
const pending = new Set(['requesting','requested','scheduled','posted'])
const ticketId = /^(?!.*\.\.)(?!.*\.(?:lock)?$)(?!SF_[a-f0-9]{32}$)[a-z0-9][a-z0-9._-]{0,79}$/i
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/
const filename = 'activity.jsonl'
const invalid = () => Error('无效的 Orca 派单记录或目录')

function identity({ticket,role,phase=role,attempt,round}) {
  if (typeof ticket !== 'string' || !ticketId.test(ticket) || !ROLES.includes(role) ||
      (phase !== role && !planning.get(phase)?.includes(role)) ||
      !Number.isSafeInteger(attempt) || attempt < 1 || !Number.isSafeInteger(round) || round < 0) throw invalid()
  return {ticket,role,phase,attempt,round}
}

function digest(token) {
  if (typeof token !== 'string' || !/^SF_[0-9a-f]{32}$/.test(token)) throw invalid()
  return createHash('sha256').update(token).digest('hex')
}

function time(at) {
  if (typeof at !== 'string' || !timestamp.test(at) || !Number.isFinite(Date.parse(at))) throw invalid()
  return new Date(at).toISOString()
}

// Rebuild the public projection even for local rows. Never spread evidence into it.
function project(row) {
  const {state,at,durationMs} = row
  if (!states.has(state)) throw invalid()
  const result = {...identity(row),state,at:time(at)}
  if (durationMs !== undefined) {
    if (!Number.isSafeInteger(durationMs) || durationMs < 0 || state === 'unknown') throw invalid()
    result.durationMs = durationMs
  }
  return result
}

function directory(dir) {
  if (typeof dir !== 'string' || !dir.trim() || !fs.lstatSync(resolve(dir)).isDirectory()) throw invalid()
  return resolve(dir)
}

function withFile(path,write,action) {
  const {O_NOFOLLOW,O_NONBLOCK,O_RDONLY,O_WRONLY,O_APPEND,O_CREAT} = fs.constants
  const flags = write ? O_WRONLY | O_APPEND | O_CREAT : O_RDONLY
  const fd = fs.openSync(path,flags | O_NOFOLLOW | O_NONBLOCK,0o600)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) throw invalid()
    return action(fd,stat)
  } finally { fs.closeSync(fd) }
}

function append(store,rows) {
  withFile(join(directory(store.dir),filename),true,(fd,stat) => {
    if (stat.mode & 0o077) fs.fchmodSync(fd,0o600)
    for (const [key,row] of rows) fs.appendFileSync(fd,JSON.stringify({key,...row})+'\n')
  })
}

export function recordActivity(store,receipt,state,started) {
  const now = Date.now()
  const row = project({...receipt,state,at:new Date(now).toISOString(),
    durationMs:state === 'unknown' ? undefined : Math.max(0,now-started)})
  append(store,[[digest(receipt.token),row]])
}

function ledger(store) {
  const rows = new Map()
  try {
    withFile(join(directory(store.dir),filename),false,fd => {
      for (const line of fs.readFileSync(fd,'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const row = JSON.parse(line)
          if (typeof row.key !== 'string' || !/^[a-f0-9]{64}$/.test(row.key)) continue
          if ((rows.get(row.key)?.state ?? 'unknown') === 'unknown') rows.set(row.key,project(row))
        } catch { /* Skip a damaged or incomplete line. */ }
      }
    })
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  return rows
}

export function roomActivity(store) {
  try { return [...ledger(store).values()] }
  catch { return [] }
}

function sameDispatch(a,b) {
  return ['ticket','role','phase','attempt','round'].every(field => a[field] === b[field])
}

// Legacy native receipts lack timestamps. File mtime approximates the event date
// only. Never infer duration from filesystem metadata or success from delivery.
function collect(groups,row,mtime) {
  const key = digest(row.token)
  const state = pending.has(row.state) ? 'unknown' : row.state
  if (!pending.has(row.state) && !['answered','failed'].includes(state)) throw invalid()
  const at = row.at === undefined ? mtime : time(row.at)
  const item = {...identity(row),state,at}
  const prior = groups.get(key)
  if (prior && !sameDispatch(prior.item,item)) throw invalid()
  if (prior && prior.item.state !== 'unknown') {
    if (state !== 'unknown' && prior.item.state !== state) throw invalid()
    return
  }
  const start = prior?.start ?? (row.state === 'requesting' && row.at !== undefined ? Date.parse(at) : undefined)
  if (state !== 'unknown' && start !== undefined && row.at !== undefined) {
    item.durationMs = Date.parse(at) - start
    if (item.durationMs < 0) throw invalid()
  }
  groups.set(key,{item,start})
}

export function importActivity(store,sourceDir) {
  try {
    const dir = directory(sourceDir)
    const groups = new Map()
    let remaining = 32 << 20
    // Only direct children. Ignore other journals in the engine attempt directory.
    for (const name of fs.readdirSync(dir).sort()) {
      if (!name.endsWith('.jsonl') || unrelated.has(name)) continue
      const file = join(dir,name)
      if (!fs.lstatSync(file).isFile()) throw invalid()
      withFile(file,false,(fd,stat) => {
        remaining -= stat.size
        if (stat.size > (8 << 20) || remaining < 0) throw invalid()
        const mtime = stat.mtime.toISOString()
        for (const line of fs.readFileSync(fd,'utf8').split('\n')) {
          if (line.trim()) collect(groups,JSON.parse(line),mtime)
        }
      })
    }
    if (!groups.size) throw invalid()
    const existing = ledger(store), additions = []
    for (const [key,{item}] of groups) {
      const prior = existing.get(key)
      if (prior && !sameDispatch(prior,item)) throw invalid()
      if (!prior || (prior.state === 'unknown' && item.state !== 'unknown')) additions.push([key,item])
    }
    if (additions.length) append(store,additions)
    return {imported:additions.length,skipped:groups.size-additions.length}
  } catch { throw invalid() }
}

function summary(rows) {
  const times = rows.flatMap(row => row.durationMs === undefined ? [] : [row.durationMs]).sort((a,b) => a-b)
  const answered = rows.filter(row => row.state === 'answered').length
  const failures = rows.filter(row => row.state === 'failed').length
  return {samples:rows.length,answered,failures,unknown:rows.length-answered-failures,
    timed:times.length,durationMs:times.length ? times.reduce((sum,ms) => sum+ms,0) : null,
    p95Ms:times[Math.ceil(times.length*0.95)-1] ?? null}
}

function windowStats(rows,from,to) {
  const stages = Object.fromEntries(Object.entries(Object.groupBy(rows,row => row.phase))
    .map(([phase,group]) => [phase,summary(group)]))
  return {from:new Date(from).toISOString(),to:new Date(to).toISOString(),...summary(rows),stages}
}

export function summarizeActivity(rows,{hours=48,now=Date.now()}={}) {
  if (!Number.isFinite(hours) || hours <= 0 || !Number.isSafeInteger(now)) throw RangeError('无效的统计窗口')
  const span = hours * 3600000, split = now - span, start = split - span
  const current = [], previous = []
  for (const row of rows) {
    const at = Date.parse(row.at)
    if (at > start && at <= now) (at > split ? current : previous).push(project(row))
  }
  return {hours,current:windowStats(current,split,now),previous:windowStats(previous,start,split)}
}

export function activityStats(store,options) {
  return summarizeActivity(roomActivity(store),options)
}
