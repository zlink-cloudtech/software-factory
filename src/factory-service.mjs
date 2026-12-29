// In-process queries for the CLI and the two Web clients. The global Web
// service deliberately has no checkout. CLI --all resolves its local override.
import { ticketRecords } from './ticket-records.mjs'
import { projects, readTickets, storage, validId } from './storage.mjs'
import { roomActivity, summarizeActivity } from './activity.mjs'
import { metricsForProjects } from './metrics.mjs'
import { configuration, label, readQueue, statistics } from './ticket-view.mjs'

const projectName = name => /[\\/\p{Cc}\p{Cf}]/u.test(name) ? '未命名项目' : label(name)

// Never treat a selector as a path. Grow all prefixes together on collisions.
function catalog(stores) {
  let width = 8
  while (new Set(stores.map(s => s.id.slice(0, width))).size < stores.length) {
    if (++width > 32) throw Error('Duplicate project')
  }
  return stores.map(s => ({ id: s.id.slice(0, width), name: projectName(s.name) }))
}

function totals(tickets, detailed) {
  const history = tickets.filter(t => t.history)
  const stats = statistics(tickets, detailed)
  return history.length ? {
    stats,
    currentStats: statistics(tickets.filter(t => !t.history), detailed),
    historyStats: statistics(history, detailed)
  } : { stats }
}

function activity(sources) {
  return sources.flatMap(({ store, projectId }) =>
    roomActivity(store).map(row => projectId ? { ...row, projectId } : row))
}

function measurements(sources, room, options) {
  return {
    metrics: metricsForProjects(sources, options),
    roomStats: summarizeActivity(room, options)
  }
}

export function factoryService({ root, config = {}, all = false }) {
  function scope(project = '') {
    if (!all) {
      if (project) return null
      const store = storage(root)
      return {
        info: { projectName: projectName(store.name) },
        sources: store.id || store.provider === 'files' ? [{ store }] : []
      }
    }
    const stores = projects(root)
    const entries = catalog(stores)
    const sources = stores.map((store, i) => ({ store, projectId: entries[i].id }))
      .filter(s => !project || s.projectId === project)
    if (project && !sources.length) return null
    return { info: { projects: entries, projectId: project }, sources }
  }

  function snapshot(project, view, hours = 48) {
    const selected = scope(project)
    if (!selected) return null
    const { info, sources } = selected
    const detailed = view !== 'console'
    for (const source of sources) {
      source.tickets = readQueue(source.store, { details: detailed, statsOnly: view === 'monitor' })
      if (all) for (const ticket of source.tickets) ticket.projectId = source.projectId
    }
    const tickets = sources.flatMap(s => s.tickets)
    const now = Date.now()
    const metadata = view === 'board' && !all ? {} : info
    const result = { ...metadata, updatedAt: new Date(now).toISOString(), ...totals(tickets, detailed) }
    if (view !== 'monitor') {
      Object.assign(result, all ? { knowledge: [] } : configuration(root, config), { tickets })
    }
    if (detailed) {
      const room = activity(sources)
      Object.assign(result, measurements(sources, room, { now, hours }))
      if (view === 'board') result.roomActivity = room.sort((a, b) => b.at.localeCompare(a.at))
    }
    return result
  }

  return {
    // Local CLI data is intentionally richer. No HTTP route exposes this method.
    status: () => ticketRecords(storage(root)).map(({ planning, ...ticket }) => ticket),
    metrics(options = {}) {
      const { sources } = scope()
      for (const source of sources) source.tickets = readTickets(source.store)
      const { metrics, roomStats } = measurements(sources, activity(sources), { now: Date.now(), ...options })
      return { ...metrics, projects: sources.length, roomStats }
    },
    console: project => snapshot(project, 'console'),
    monitor: (project, hours) => snapshot(project, 'monitor', hours),
    board: project => snapshot(project, 'board'),
    ticket(project, id) {
      if (all && !project) return null
      try { validId(id) } catch { return null }
      const source = scope(project)?.sources[0]
      if (!source) return null
      const row = readQueue(source.store, { ticketId: id }).find(t => t.id === id)
      if (!row) return null
      return all ? { ...row, projectId: project } : row
    },
    dispatches(project, page = 1) {
      const selected = scope(project)
      if (!selected) return null
      const rows = activity(selected.sources).sort((a, b) => b.at.localeCompare(a.at))
      const size = 20
      return { total: rows.length, page, size, rows: rows.slice((page - 1) * size, page * size) }
    }
  }
}
