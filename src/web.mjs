import { createServer } from 'node:http'
import { once } from 'node:events'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { approvalAdapters } from './adapters/approval/registry.mjs'
import { planningEntry, planningRole, requirementType } from './spec-schema.mjs'
import { ticketKind } from './productivity.mjs'
import { storage, projects, readTickets, readEvents } from './storage.mjs'
import { metricsForProjects } from './metrics.mjs'
import { roomActivity, summarizeActivity } from './activity.mjs'
import { ROLES, TICKET_STATES as states } from './contract.mjs'
import { boardProgress } from './scheduler.mjs'
import { prometheus } from './prometheus.mjs'

const page = fileURLToPath(new URL('./web.html', import.meta.url))
const stages = new Set([...states, 'start', 'spec', 'spec-drafted', 'clarify', 'clarification-required', 'clarified', 'tech', 'tech-planned', 'spec-check', 'spec-fix', 'spec-revised', 'spec-gate', 'issue', 'issue-ready', 'build', 'check', 'review', 'repair', 'approve', 'policy',
  'integrate', 'integration-check', 'fast-forward'])
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null
const label = s => typeof s === 'string' ? s
  .replace(/(?:bearer\s+|(?:password|token|api[-_]?key|secret)\s*[:=]\s*)\S+|\b(?:sk[-_]|ghp_|github_pat_)\S{12,}|SF_[a-f0-9]{32}/gi, '[redacted]')
  .replace(/(?:https?:\/\/|(?:[A-Za-z]:|~)?[\\/])\S[^\r\n]*/gi, '[redacted]')
  .slice(0, 180) : ''

// Refuse links at every level. Never accept a path from the HTTP client.
function regular(file, limit = Infinity) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  return stat?.isFile() && stat.size <= limit && realpathSync(file) === file
}

function evidence(directory, file) {
  try {
    const path = join(directory, file)
    return regular(path, 8 * 1024 * 1024) ? readFileSync(path, 'utf8') : ''
  } catch { return '' }
}

function verdict(directory, role, round, allowed) {
  try {
    const { verdict } = JSON.parse(evidence(directory, `${round}-${role}.json`))
    return allowed.includes(verdict) ? verdict : null
  } catch { return null }
}


const roomStates = new Set(['requesting', 'requested', 'scheduled', 'posted', 'answered'])

// Keep only the last valid progress code per phase and round. Never expose
// the private receipt or infer a stage result from a dispatch update.
function roomProgress(directory, id, attempt, entry) {
  const progress = new Map()
  for (const line of evidence(directory, 'room.jsonl').split('\n')) {
    if (!line) continue
    try {
      const { ticket, attempt: run, role, phase, round, state } = JSON.parse(line)
      if (ticket !== id || run !== attempt || !ROLES.includes(role) ||
          !Number.isSafeInteger(round) || round < 0 || !roomStates.has(state)) continue
      // Legacy and development receipts use the role as the event stage.
      if (phase !== undefined && (typeof phase !== 'string' || planningRole(phase,entry) !== role)) continue
      progress.set((phase ?? role) + ':' + round, state)
    } catch { /* Skip incomplete JSONL appends. */ }
  }
  return progress
}

// Never expose decision prose, worker output, usernames or changed file paths.
const reasonCodes = ['explicit-human','unknown-lines','manual-mode','human-path','diff-limit']
function mergeSummary(item) {
  const { merge, head } = item
  if (!merge || !['auto','risk-based','manual'].includes(merge.mode)) return null
  const reasons = Array.isArray(merge.reasons) ? merge.reasons : []
  const { action, at } = merge.decision ?? {}
  return {
    mode: merge.mode,
    head: typeof head === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) ? head : null,
    reasons: reasonCodes.filter(code => reasons.includes(code)),
    queuedAt: date(merge.queuedAt),
    decision: ['approve','reject'].includes(action) ? { action, at: date(at) } : null
  }
}

// Advisory evidence stays private apart from a candidate-bound probability.
function adviceSummary(directory, item, head) {
  const snapshot = item.merge?.snapshot
  if (!head || typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot)) return null
  try {
    const legacy = !lstatSync(join(directory,'approval-advice.json'), {throwIfNoEntry:false})
    const data = JSON.parse(evidence(directory, legacy ? 'system-one.json' : 'approval-advice.json'))
    const provider = data.provider
    if (typeof provider !== 'string' || !Object.hasOwn(approvalAdapters,provider) ||
        (legacy && provider !== 'systemOne') || data.id !== item.id || data.attempt !== item.attempt ||
        data.head !== head || data.snapshot !== snapshot) return null
    if (data.status === 'unavailable') return { provider, status:'unavailable' }
    const p = data.probability
    if (data.status === 'ok' && Number.isFinite(p) && p >= 0 && p <= 1)
      return { provider, status:'ok', probability:p }
  } catch { /* A missing or unreadable receipt gives no advice. */ }
  return null
}

function* eventHistory(store, directory, id, attempt) {
  if (store.provider === 'sqlite') {
    for (const event of readEvents(store, id)) if (event.attempt === attempt) yield event
    return
  }
  for (const line of evidence(directory, 'events.jsonl').split('\n')) {
    try { yield JSON.parse(line) } catch { /* An append may still be in flight. */ }
  }
}

// Only expose known categories. The raw error can contain paths and runner output.
function blocker(item, directory) {
  if (item.state === 'held' && typeof item.error === 'string' && item.error.startsWith('Protected path: '))
    return 'protected-path'
  if (item.state === 'failed' && item.attempt && item.error === 'build 执行失败，详情见 error.json') {
    try {
      const { stage, message } = JSON.parse(evidence(directory, 'error.json'))
      if (stage === 'build' && typeof message === 'string' && /^build 超时 \(\d+ ms\)$/.test(message)) return 'build-timeout'
    } catch { /* Missing or incomplete diagnostics leave the cause unknown. */ }
  }
  return null
}

function summarize(store, item) {
  const { id, state } = item
  if (!states.includes(state) || label(id) !== id) throw new Error('Invalid record')
  const attempt = count(item.attempt)
  const directory = join(store.dir, 'runs', id, String(attempt))
  const merge = mergeSummary(item)
  const events = []
  let round = 0
  let review = null
  let approval = null
  if (attempt && state !== 'queued') {
    const progress = roomProgress(directory, id, attempt, item.entry)
    for (const e of eventHistory(store, directory, id, attempt)) {
      const at = date(e?.at)
      if (!at || !stages.has(e.stage)) continue
      const explicitRound = Number.isSafeInteger(e.round) && e.round >= 0
      // Planning turns have their own numbering, independent of code repairs.
      if (explicitRound && !planningRole(e.stage,item.entry)) round = e.round
      const event = { stage: e.stage, at, round: explicitRound ? e.round : round }
      const room = explicitRound && progress.get(e.stage + ':' + e.round)
      if (room) event.room = room
      events.push(event)
    }
    const lastReview = events.findLast(e => e.stage === 'review')
    if (lastReview) review = verdict(directory, 'review', lastReview.round, ['PASS', 'FAIL'])
    if (events.some(e => e.stage === 'approve')) approval = verdict(directory, 'approve', round, ['MERGE', 'HOLD'])
  }
  const advice = attempt && state !== 'queued' ? adviceSummary(directory, item, merge?.head) : null
  return {
    id, title: label(item.title), kind: item.kind, state, attempt, round, review, approval, events,
    // Never expose URLs or other remote metadata from a queue record.
    issueNumber: Number.isSafeInteger(item.issue?.number) && item.issue.number > 0 ? item.issue.number : null,
    prNumber: ['pr-open', 'merged', 'rejected'].includes(state) && Number.isSafeInteger(item.pr?.number) && item.pr.number > 0
      ? item.pr.number : null,
    merge, needsHuman: item.needsHuman === true, blocker: blocker(item, directory),
    approvalAdvice: advice,
    // Preserve the old dashboard field for consumers of System One receipts.
    systemOne: advice?.provider === 'systemOne' ? {status:advice.status,probability:advice.probability} : null,
    autoMerge: state === 'pr-open' && ['merged','waiting','blocked','unavailable'].includes(item.autoMerge)
      ? item.autoMerge : null,
    stage: stages.has(item.stage) ? item.stage : events.at(-1)?.stage ?? state,
    dependsOn: item.dependsOn.filter(id =>
      typeof id === 'string' && label(id) === id && /^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i.test(id)),
    updatedAt: date(item.updatedAt) ?? date(item.createdAt)
  }
}

function knowledgeSummary(root, source) {
  const entry = typeof source.entry === 'string' ? source.entry : 'README.md'
  let available = false
  try {
    const dir = resolve(root, source.root)
    const file = resolve(dir, entry)
    const rel = relative(dir, file)
    available = !isAbsolute(entry) && !rel.startsWith('..' + sep) && !isAbsolute(rel)
      && /\.md$/i.test(entry) && regular(file)
  } catch { /* A missing external library should not hide the board. */ }
  const kind = ['architecture', 'product'].includes(source.kind) ? source.kind : 'other'
  return { kind, entry: label(basename(entry)), required: !!source.required, available }
}

// Operator annotations are local to a registered project. They never write
// through to the queue or carry over to a later attempt or changed record.
function annotateHistory(store, tickets) {
  if (store.provider !== 'sqlite') return
  let notes
  try { notes = JSON.parse(evidence(store.dir, 'board-history.json')) }
  catch { return }
  if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return
  const ids = new Set(tickets.map(t => t.id))
  for (const t of tickets) {
    if (!Object.hasOwn(notes, t.id) || !t.updatedAt || !t.attempt ||
        !['failed', 'held', 'planned', 'candidate', 'merged', 'rejected'].includes(t.state)) continue
    const note = notes[t.id]
    if (note?.state !== t.state || note.attempt !== t.attempt || note.updatedAt !== t.updatedAt) continue
    const { reason, by, pr } = note
    if (reason === 'superseded' && by !== t.id && ids.has(by)) t.history = { reason, by }
    if (['delivered', 'verify'].includes(reason) && Number.isSafeInteger(pr) && pr > 0)
      t.history = { reason, pr }
    if (reason === 'closed' && ['merged', 'rejected'].includes(t.state)) t.history = { reason }
  }
}

// Join only exact project-local tracker identities. Keep the underlying rows
// and their event timelines for history and retrospective metrics.
function trackerKey(item) {
  const key = item.external?.key
  if (typeof key === 'string' && /^(gh|glab):[\w.-]+(?:\/[\w.-]+)+#[1-9]\d*$/.test(key)) return key.toLowerCase()
  if (item.state !== 'planned') return
  const { provider, number, url } = item.issue ?? {}
  if (!Number.isSafeInteger(number) || number <= 0 || typeof url !== 'string') return
  const match = provider === 'gh' ? /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)$/.exec(url)
    : provider === 'glab' && /^https:\/\/gitlab\.com\/([\w.-]+(?:\/[\w.-]+)+)\/-\/issues\/(\d+)$/.exec(url)
  if (match && match[2] === String(number)) return provider + ':' + match[1].toLowerCase() + '#' + number
}

function groupAttempts(store, items, tickets) {
  const groups = new Map()
  for (const [i, item] of items.entries()) {
    const key = trackerKey(item)
    const ticket = tickets[i]
    if (!key || ticket.history) continue
    const n = Number(key.split('#')[1])
    if (!Number.isSafeInteger(n)) continue
    ticket.issueNumber = n
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ ticket, created: date(item.createdAt) ?? ticket.updatedAt ?? '' })
  }
  for (const [key, rows] of groups) {
    let progress
    if (store.provider === 'sqlite') {
      try { progress = boardProgress(store, key) } catch { /* Preserve the queue if control data is unavailable. */ }
    }
    rows.sort((a,b) => Number(b.ticket.id === progress?.id) - Number(a.ticket.id === progress?.id) ||
      Number(a.ticket.state === 'planned') - Number(b.ticket.state === 'planned') ||
      b.created.localeCompare(a.created) || b.ticket.id.localeCompare(a.ticket.id))
    const current = rows[0].ticket
    for (const {ticket} of rows.slice(1)) {
      if (['held','failed','planned','candidate','rejected','merged'].includes(ticket.state))
        ticket.history = {reason:'superseded', by:current.id}
    }
    if (current.id !== progress?.id || !Number.isSafeInteger(progress.pr) || progress.pr <= 0) continue
    current.prNumber = progress.pr
    if (progress.state === 'done') current.history = {reason:'delivered', pr:progress.pr}
  }
}

function readQueue(store) {
  if (store.provider === 'files') {
    const queue = join(store.dir, 'queue')
    if (!lstatSync(queue, { throwIfNoEntry: false })) return []
    if (realpathSync(queue) !== queue) throw new Error('Linked queue')
    for (const file of readdirSync(queue)) {
      if (file.endsWith('.json') && !regular(join(queue, file), 8 * 1024 * 1024)) throw new Error('Invalid record')
    }
  }
  const items = readTickets(store)
  const tickets = items.map(item => {
    const kind = ticketKind(item.kind)
    const entry = planningEntry(requirementType(item.type, kind), item.entry)
    return summarize(store, { ...item, kind, entry })
  })
  annotateHistory(store, tickets)
  groupAttempts(store, items, tickets)
  return tickets
}

function statistics(tickets) {
  const stats = {
    total: tickets.length, ...Object.fromEntries(states.map(state => [state, 0])),
    reviews: 0, repairs: 0, firstPass: 0, approvalHolds: 0
  }
  for (const item of tickets) {
    stats[item.state]++
    stats.reviews += item.events.filter(e => e.stage === 'review').length
    const repairs = item.events.filter(e => e.stage === 'repair').length
    stats.repairs += repairs
    if (item.state === 'merged' && repairs === 0) stats.firstPass++
    if (item.approval === 'HOLD') stats.approvalHolds++
  }
  return stats
}

function configuration(root, config) {
  return {
    team: label(config.orcaTeam?.name ?? config.team ?? 'standard'), baseBranch: label(config.baseBranch), runner: label(config.runner ?? 'codex'),
    concurrency: count(config.concurrency ?? 2), maxRepairs: count(config.maxRepairs ?? 1),
    knowledge: (config.knowledge ?? []).map(source => knowledgeSummary(root, source)),
    deliveryMode: config.delivery?.mode === 'pull-request' ? 'pull-request' : 'local',
    mergeMode: ['auto','manual'].includes(config.merge?.mode) ? config.merge.mode : 'risk-based'
  }
}

// A selector is matched exclusively against the registry, never used as a path.
// Extend colliding prefixes together so even identically named projects differ.
function board(root, config, all, selected) {
  const stores = all ? projects() : [storage(root)].filter(s => s.provider === 'files' || s.id)
  let width = 8
  while (all && new Set(stores.map(s => s.id.slice(0, width))).size < stores.length) {
    if (++width > 32) throw Error('Duplicate project')
  }
  const catalog = stores.map(s => ({
    id: s.id?.slice(0, width) ?? '',
    name: /[\\/\p{Cc}\p{Cf}]/u.test(s.name) ? '未命名项目' : label(s.name)
  }))
  const sources = []
  const room = []
  for (const [index, store] of stores.entries()) {
    const projectId = catalog[index].id
    if (selected && selected !== projectId) continue
    const tickets = readQueue(store)
    if (all) for (const item of tickets) item.projectId = projectId
    sources.push({ store, tickets })
    for (const row of roomActivity(store)) room.push(all ? { ...row, projectId } : row)
  }
  if (selected && !sources.length) return null
  const tickets = sources.flatMap(source => source.tickets)
  const history = tickets.filter(t => t.history)
  const now = Date.now()
  return {
    ...(all ? { projects: catalog, projectId: selected, knowledge: [] } : configuration(root, config)),
    updatedAt: new Date(now).toISOString(), stats: statistics(tickets), tickets,
    ...(history.length ? {
      currentStats: statistics(tickets.filter(t => !t.history)),
      historyStats: statistics(history)
    } : {}),
    metrics: metricsForProjects(sources, { now }),
    roomActivity: room.sort((a, b) => b.at.localeCompare(a.at)),
    roomStats: summarizeActivity(room, { now })
  }
}

export async function serve(root, config, { port = 4317, all = false } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid board port')
  if (!all) root = realpathSync(root)
  // A temporary checkout can be removed while the server is still running.
  if (!regular(page)) throw new Error('Board page unavailable')
  const html = readFileSync(page)
  // Read once at startup. Never accept a Prometheus address or query from a client.
  const probe = prometheus(process.env.FACTORY_PROMETHEUS_URL)
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const send = (code, body, type = 'text/plain') => {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    const { host, origin } = req.headers
    const suffix = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort
    if (!['127.0.0.1' + suffix, 'localhost' + suffix].includes(host) ||
        (origin && origin !== 'http://' + host) ||
        (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-dest'] !== 'document')) {
      return send(403, 'Forbidden')
    }
    if (req.method !== 'GET') return send(405, 'GET only')
    const route = req.url.split('?')[0]
    try {
      if (route === '/') return send(200, html, 'text/html')
      if (route === '/api/telemetry') {
        // A fixed endpoint: any query string is refused, and remote failures
        // stay isolated from /api/board.
        if (!probe || req.url !== route) return send(404, 'Not found')
        return void probe.read().then(result => result.status === 'ok'
          ? send(200, JSON.stringify({ samples: result.samples }), 'application/json')
          : send(503, 'Telemetry unavailable'), () => send(503, 'Telemetry unavailable'))
      }
      if (route === '/api/board') {
        const query = new URLSearchParams(req.url.slice(route.length))
        const selected = query.get('project') || ''
        if (query.getAll('project').length > 1 || (!all && selected)) return send(404, 'Not found')
        const data = board(root, config, all, selected)
        return data ? send(200, JSON.stringify(data), 'application/json') : send(404, 'Not found')
      }
      return send(404, 'Not found')
    } catch { return send(503, 'Board unavailable') }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}
