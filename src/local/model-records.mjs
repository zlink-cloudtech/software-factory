import { ensure } from '../core/errors.mjs'
import { digest } from '../identity.mjs'

// Additive to the ledger. A crash after dispatch leaves the requested route
// visible, with a null actual_model until the host observes a model request.
function available(db) {
  return db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='role_models'").get()
}

export function recordSelection(db, run, child, task, selection) {
  db.exec(`CREATE TABLE IF NOT EXISTS role_models (
    run_id TEXT NOT NULL, revision INTEGER NOT NULL, child TEXT NOT NULL,
    task TEXT, selection TEXT NOT NULL CHECK(json_valid(selection)), warning TEXT, actual_model TEXT,
    PRIMARY KEY(run_id, revision, child),
    FOREIGN KEY(run_id, revision) REFERENCES events(run_id, revision)
  ) STRICT`)
  const warning = selection.fallback ? digest(JSON.stringify([selection.role, selection.attempts])) : null
  const notify = warning && !db.prepare('SELECT 1 FROM role_models WHERE run_id=? AND warning=? LIMIT 1')
    .get(run.id, warning)
  db.prepare('INSERT INTO role_models VALUES(?, ?, ?, ?, ?, ?, NULL)')
    .run(run.id, run.revision, child, task, JSON.stringify(selection), warning)
  return Boolean(notify)
}

export function confirmModel(db, run, child, model) {
  const { changes } = db.prepare('UPDATE role_models SET actual_model=? WHERE run_id=? AND revision=? AND child=?')
    .run(model, run.id, run.revision, child)
  ensure(changes === 1, 'STORAGE')
}

export function modelRecords(db, id, revision) {
  if (!available(db)) return []
  const rows = db.prepare(`SELECT revision, child, task, selection, actual_model AS actualModel FROM role_models
    WHERE run_id=? AND (? IS NULL OR revision=?) ORDER BY revision, rowid`).all(id, revision ?? null, revision ?? null)
  return rows.map(({ selection, ...row }) => ({ ...row, ...JSON.parse(selection) }))
}

export function modelMetrics(db) {
  if (!available(db)) return []
  const byRole = new Map()
  for (const row of db.prepare(`SELECT json_extract(selection, '$.role') AS role, actual_model AS model,
      count(*) AS total, count(warning) AS fallbacks FROM role_models GROUP BY role, actual_model`).iterate()) {
    if (!byRole.has(row.role)) byRole.set(row.role, { role: row.role, dispatches: 0, fallbacks: 0, usage: [] })
    const group = byRole.get(row.role)
    group.dispatches += row.total
    group.fallbacks += row.fallbacks
    if (row.model) group.usage.push({ model: row.model, count: row.total })
  }
  return Array.from(byRole.values(), group => ({ ...group, fallbackRate: group.fallbacks / group.dispatches }))
}
