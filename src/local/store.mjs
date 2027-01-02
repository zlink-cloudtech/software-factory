import { confirmModel, modelMetrics, modelRecords, recordSelection } from './model-records.mjs'
import { validateDelivery } from './validate-delivery.mjs'
import { digest } from '../identity.mjs'
import { closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { checkCommands, limits, terminal } from '../contract.mjs'
import { ensure, FactoryError } from '../core/errors.mjs'
import { validateQuestion, validateStoredPlan, verdict } from '../core/rules.mjs'

const applicationIds = { 'runs.sqlite': 0x53464d31, 'lock.sqlite': 0x53464c31 }
const schema = `
  CREATE TABLE runs (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, active INTEGER NOT NULL,
    snapshot TEXT NOT NULL CHECK (json_valid(snapshot)), checksum TEXT NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX one_active_run ON runs(active) WHERE active=1;
  CREATE TABLE events (
    run_id TEXT NOT NULL REFERENCES runs(id), revision INTEGER NOT NULL,
    at TEXT NOT NULL, kind TEXT NOT NULL, stage TEXT NOT NULL, reason TEXT,
    duration_ms INTEGER, denied INTEGER NOT NULL, child TEXT,
    next_stage TEXT NOT NULL, round INTEGER NOT NULL, exit_code INTEGER, verdict TEXT,
    PRIMARY KEY (run_id, revision)
  ) STRICT;
  CREATE TRIGGER immutable_event BEFORE UPDATE ON events BEGIN SELECT raise(ABORT, 'append only'); END;
  CREATE TRIGGER retained_event BEFORE DELETE ON events BEGIN SELECT raise(ABORT, 'append only'); END;
`
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const isDigest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

function guardStorage(fn) {
  try { return fn() }
  catch (e) {
    if (e instanceof FactoryError && ['BUSY', 'STALE'].includes(e.code)) throw e
    throw new FactoryError(e?.errcode === 5 ? 'BUSY' : 'STORAGE')
  }
}

function privatePath(info) {
  return info.uid === process.getuid?.() && (info.mode & 0o077) === 0
}

// Publish both databases together. An existing workspace directory is never
// treated as a request to recreate a lost database, even if it is empty.
function initialize(dir) {
  const temp = mkdtempSync(dir + '.')
  let published = false
  try {
    for (const name of Object.keys(applicationIds)) open(temp, name, false, true).close()
    if (stat(dir)) return
    try {
      renameSync(temp, dir)
      published = true
    } catch (e) {
      // Another process published a non-empty directory first.
      if (e.code !== 'EEXIST' && e.code !== 'ENOTEMPTY') throw e
    }
  } finally {
    if (!published) rmSync(temp, { recursive: true, force: true })
  }
}

function ensureDirectories(home, root, create) {
  let dir = realpathSync(home)
  const key = digest(root)
  for (const part of ['.software-factory', 'v1', key]) {
    dir = join(dir, part)
    const rel = relative(root, dir)
    ensure(rel === '..' || rel.startsWith('..' + sep), 'STORAGE')
    let info = stat(dir)
    if (!info) {
      if (!create) return null
      if (part === key) initialize(dir)
      else {
        try { mkdirSync(dir, { mode: 0o700 }) }
        catch (e) { if (e.code !== 'EEXIST') throw e }
      }
      info = stat(dir)
    }
    ensure(info?.isDirectory() && privatePath(info), 'STORAGE')
  }
  return dir
}

const fileId = info => `${info.dev}:${info.ino}`

function inspect(file) {
  const entry = stat(file)
  ensure(entry, 'STORAGE')
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    let info = suffix ? stat(file + suffix) : entry
    // On macOS lstat can observe a sidecar just unlinked by a committing
    // writer. Check the current directory entry, including any replacement.
    if (suffix && info?.nlink === 0) info = stat(file + suffix)
    if (info) ensure(info.isFile() && info.nlink === 1 && privatePath(info), 'STORAGE')
  }
  return fileId(entry)
}

function identity(dir) {
  ensure(dir, 'STORAGE')
  return Object.keys(applicationIds).map(name => inspect(join(dir, name))).join('/')
}

function open(dir, name, readOnly, fresh = false) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const file = join(dir, name)
  let created
  if (fresh) {
    const fd = openSync(file, 'wx', 0o600)
    try { created = fileId(fstatSync(fd)) }
    finally { closeSync(fd) }
  }
  const before = inspect(file)
  if (fresh) ensure(before === created, 'STORAGE')
  // Node 22.13 treats SQLite URI filenames as literal paths. Recheck the
  // private file before issuing any SQL, including first-use initialization.
  const db = new DatabaseSync(file, { readOnly })
  const ledger = name === 'runs.sqlite'
  const applicationId = applicationIds[name]
  try {
    ensure(inspect(file) === before, 'STORAGE')
    db.exec(`PRAGMA busy_timeout = ${ledger ? 1000 : 0}; PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON`)
    if (!readOnly) db.exec('PRAGMA synchronous = FULL')
    if (fresh) db.exec(`BEGIN IMMEDIATE; ${ledger ? schema : ''}
      PRAGMA application_id = ${applicationId}; PRAGMA user_version = 1; COMMIT;`)
    ensure(db.prepare('PRAGMA application_id').get().application_id === applicationId &&
      db.prepare('PRAGMA user_version').get().user_version === 1 &&
      db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok', 'STORAGE')
    return db
  } catch (e) {
    db.close()
    throw e
  }
}

const stages = new Set(['product', 'confirm_spec', 'architect', 'design_review', 'plan', 'clarify', 'build', 'check', 'review', 'repair', 'ready', 'closed', 'blocked'])

function validFile(file, i, files) {
  const { path, executable } = file
  return Object.keys(file).length === 3 && isDigest(file.digest) && typeof executable === 'boolean' &&
    typeof path === 'string' && path.length <= 512 && !/[\\:\u0000-\u001f\u007f]/u.test(path) &&
    path.split('/').every(part => part && !part.startsWith('.')) && (!i || files[i - 1].path < path)
}

function validate(run) {
  const legacy = run.schema === 1
  ensure((legacy || run.schema === 2 && run.stage !== 'plan') && /^[0-9a-f-]{36}$/.test(run.id) && isDigest(run.owner) &&
    Number.isSafeInteger(run.revision) && run.revision > 0 && stages.has(run.stage) &&
    typeof run.request === 'string' && run.request.length <= 4000 &&
    Array.isArray(run.clarifications) && run.clarifications.length <= limits.questions &&
    checkCommands.includes(run.command) && isDigest(run.fingerprint) &&
    isDigest(run.baseline.index) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(run.baseline.head) &&
    typeof run.baseline.branch === 'string' && run.baseline.branch.length &&
    Array.isArray(run.candidates) && (!legacy || run.candidates.length <= 1 + limits.repairs), 'STORAGE')
  if (legacy && run.plan) validateStoredPlan(run.plan)
  if (!legacy) validateDelivery(run, isDigest)
  if (run.testsFirst !== undefined) ensure(typeof run.testsFirst === 'boolean', 'STORAGE')
  if (run.planningSkill !== undefined) {
    const { name, revision, digest } = run.planningSkill
    ensure(name === 'factory-delivery' && Number.isSafeInteger(revision) && revision > 0 && isDigest(digest), 'STORAGE')
  }
  if (run.pending) ensure(run.pending.stage === run.stage && !terminal(run.stage) &&
    run.stage !== 'blocked' && run.stage !== 'clarify', 'STORAGE')
  ensure((run.stage === 'blocked') === Boolean(run.block), 'STORAGE')
  if (run.block) ensure(stages.has(run.block.stage) && !terminal(run.block.stage) &&
    run.block.stage !== 'blocked' && /^[A-Z_]+$/.test(run.block.reason), 'STORAGE')
  if (run.stage === 'clarify') {
    if (typeof run.question === 'string') ensure(run.question, 'STORAGE')
    else validateQuestion(run.question, legacy)
  }
  if (legacy && ['build', 'check', 'review', 'repair', 'ready'].includes(run.stage)) ensure(run.plan, 'STORAGE')
  const last = run.candidates.at(-1)
  if (last) ensure((!legacy || run.plan) && last.fingerprint === run.fingerprint, 'STORAGE')
  else ensure(run.fingerprint === digest(JSON.stringify([run.baseline, []])), 'STORAGE')
  for (const [i, c] of run.candidates.entries()) {
    ensure(c.round === i + 1 && isDigest(c.writer) &&
      typeof c.summary === 'string' && c.summary.trim() && c.summary.length <= limits.summaryUnits &&
      Array.isArray(c.files) && c.files.length > 0 && c.files.length <= limits.maxFiles &&
      c.files.every(validFile) && c.fingerprint === digest(JSON.stringify([run.baseline, c.files])), 'STORAGE')
    if (c.check !== null) ensure(c.check.fingerprint === c.fingerprint && c.check.command === run.command &&
      Number.isSafeInteger(c.check.exitCode) && c.check.exitCode >= 0 &&
      Number.isSafeInteger(c.check.durationMs) && c.check.durationMs >= 0 &&
      Array.isArray(c.check.hints) && c.check.hints.every(h => typeof h === 'string'), 'STORAGE')
    if (c.review !== null) ensure(c.check?.exitCode === 0 && c.review.fingerprint === c.fingerprint &&
      isDigest(c.review.reviewer) && run.candidates.every(other => other.writer !== c.review.reviewer &&
        (other === c || other.review?.reviewer !== c.review.reviewer)) &&
      (!legacy || verdict(run.plan, { evidence: c.review.evidence, findings: c.review.findings }) === c.review.verdict), 'STORAGE')
    if (legacy && c !== last) ensure(c.check?.exitCode > 0 || c.review?.verdict === 'changes', 'STORAGE')
  }
  if (run.stage === 'check') ensure(last && !last.check, 'STORAGE')
  if (run.stage === 'review') ensure(last?.check?.exitCode === 0 && !last.review, 'STORAGE')
  if (run.stage === 'repair') ensure(last?.check?.exitCode > 0 || last?.review?.verdict === 'changes', 'STORAGE')
  if (run.stage === 'ready') ensure(last?.review?.verdict === 'pass', 'STORAGE')
}

function decode(row) {
  ensure(row.checksum === digest(row.snapshot), 'STORAGE')
  const run = JSON.parse(row.snapshot)
  validate(run)
  ensure(run.id === row.id && run.revision === row.revision && row.active === Number(!terminal(run.stage)), 'STORAGE')
  return run
}

function latest(db) {
  const row = db.prepare('SELECT * FROM runs ORDER BY rowid DESC LIMIT 1').get()
  return row ? decode(row) : null
}

function transaction(db, begin, operation) {
  db.exec(begin)
  try {
    const result = operation(db)
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

const dataVersion = db => db.prepare('PRAGMA data_version').get().data_version

function readLedger(db, query) {
  return transaction(db, 'BEGIN', () => {
    // quick_check misses orphaned events. The primary key makes revisions
    // unique, so their count and endpoints prove each log is contiguous.
    ensure(!db.prepare('PRAGMA foreign_key_check').get(), 'STORAGE')
    const gap = db.prepare(`SELECT 1 FROM runs r LEFT JOIN events e ON e.run_id=r.id
      GROUP BY r.id HAVING r.revision < 1 OR count(e.revision) <> r.revision
        OR min(e.revision) <> 1 OR max(e.revision) <> r.revision LIMIT 1`).get()
    ensure(!gap, 'STORAGE')
    return query(db)
  })
}

function commit(db, input, event, version) {
  const at = new Date().toISOString()
  const run = { ...input, revision: input.revision + 1, updatedAt: at }
  validate(run)
  const json = JSON.stringify(run)
  const active = Number(!terminal(run.stage))
  return transaction(db, 'BEGIN IMMEDIATE', () => {
    // Changes from another connection while this one owns the worktree lock
    // must not be overwritten. This connection's own commits keep the version.
    ensure(dataVersion(db) === version, 'STORAGE')
    if (!input.revision) {
      db.prepare('INSERT INTO runs VALUES(?, ?, ?, ?, ?)').run(run.id, run.revision, active, json, digest(json))
    } else {
      const { changes } = db.prepare('UPDATE runs SET revision=?, active=?, snapshot=?, checksum=? WHERE id=? AND revision=? AND active=1')
        .run(run.revision, active, json, digest(json), run.id, input.revision)
      ensure(changes === 1, 'STALE')
    }
    const candidate = run.candidates.at(-1)
    const completed = event.kind === 'finished' || event.kind === 'blocked'
    const check = completed && event.stage === 'check' ? candidate?.check : null
    const review = completed && event.stage === 'review' ? candidate?.review : null
    db.prepare('INSERT INTO events VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      run.id, run.revision, at, event.kind, event.stage, event.reason ?? null, event.durationMs ?? null,
      event.denied ?? 0, event.child ?? null, run.stage, run.candidates.length, check?.exitCode ?? null,
      review?.verdict ?? null)
    if (run.schema === 2) {
      // Additive metadata keeps existing v1 databases readable before their
      // first v2 write. It is committed in the same transaction as the event.
      db.exec(`CREATE TABLE IF NOT EXISTS progress (
        run_id TEXT NOT NULL, revision INTEGER NOT NULL, spec_version INTEGER NOT NULL,
        design_version INTEGER NOT NULL, iteration INTEGER, build_round INTEGER, task_count INTEGER,
        parallelism INTEGER, design_verdict TEXT, PRIMARY KEY (run_id, revision),
        FOREIGN KEY(run_id, revision) REFERENCES events(run_id, revision)
      ) STRICT`)
      const cursor = Object.hasOwn(event, 'cursor') ? event.cursor : run.cursor
      const built = event.stage === 'build' && event.kind === 'finished' && run.stage === 'check'
      const assessed = event.stage === 'design_review' && completed
      db.prepare('INSERT INTO progress VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        run.id, run.revision, run.specs.length, run.designs.length, cursor?.iteration ?? null,
        cursor?.round ?? null, built ? candidate.executions.length : run.pending?.jobs?.length ?? null,
        built ? candidate.parallelism : null, assessed ? run.designs.at(-1)?.review?.verdict ?? null : null)
    }
    return run
  })
}

function history(db, id, limit) {
  if (!db) return []
  const extended = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='progress'").get()
  const columns = extended ? `, spec_version AS specVersion, design_version AS designVersion,
    iteration, build_round AS buildRound, task_count AS taskCount, parallelism, design_verdict AS designVerdict` : ''
  const join = extended ? 'LEFT JOIN progress USING(run_id, revision)' : ''
  const events = db.prepare(`SELECT run_id AS id, revision, at, kind, stage, reason, duration_ms AS durationMs, denied, child,
    next_stage AS nextStage, round, exit_code AS exitCode, verdict ${columns}
    FROM events ${join} WHERE (? IS NULL OR run_id=?) ORDER BY events.rowid DESC LIMIT ?`)
    .all(id ?? null, id ?? null, limit).reverse()
  for (const event of events) {
    if (event.kind === 'started' && event.child) event.models = modelRecords(db, event.id, event.revision)
  }
  return events
}

function metrics(db) {
  const summary = { runs: 0, ready: 0, blocked: 0, closed: 0, active: 0, pending: 0, repairs: 0,
    designReturns: 0, iterations: 0, tasks: 0, buildRounds: 0, peakParallelism: 0, checkFailures: 0, reviewChanges: 0, denied: 0, stages: [], reasons: [] }
  summary.models = modelMetrics(db)
  if (!db) return summary
  for (const row of db.prepare('SELECT * FROM runs').iterate()) {
    const { stage, pending, candidates, designs } = decode(row)
    summary.designReturns += designs?.filter(d => d.review && d.review.verdict !== 'pass').length ?? 0
    for (const candidate of candidates) {
      if (candidate.review?.verdict === 'pass') summary.iterations++
      if (!candidate.executions) continue
      if (!candidate.repairs) {
        summary.buildRounds++
        summary.tasks += candidate.executions.length
      }
      summary.peakParallelism = Math.max(summary.peakParallelism, candidate.parallelism)
    }
    summary.runs++
    if (pending) summary.pending++
    summary[terminal(stage) || stage === 'blocked' ? stage : 'active']++
  }
  Object.assign(summary, db.prepare(`SELECT
    count(*) FILTER(WHERE stage='repair' AND kind='started') AS repairs,
    count(*) FILTER(WHERE exit_code > 0) AS checkFailures,
    count(*) FILTER(WHERE verdict='changes') AS reviewChanges,
    coalesce(sum(denied), 0) AS denied FROM events`).get())
  summary.stages = db.prepare(`SELECT stage, count(*) AS attempts, round(avg(duration_ms)) AS meanMs,
    max(duration_ms) AS maxMs FROM events WHERE duration_ms IS NOT NULL GROUP BY stage ORDER BY stage`).all()
  summary.reasons = db.prepare(`SELECT reason, count(*) AS count FROM events WHERE reason IS NOT NULL
    GROUP BY reason ORDER BY count DESC, reason`).all()
  return summary
}

// The lock connection lives across awaits. The ledger has its own short
// transactions so a crash still leaves a visible, committed start record.
export function storeFor(root, home = homedir()) {
  root = realpathSync(root)
  function read(query) {
    return guardStorage(() => {
      const dir = ensureDirectories(home, root, false)
      if (!dir) return query(null)
      open(dir, 'lock.sqlite', true).close()
      const db = open(dir, 'runs.sqlite', true)
      try { return readLedger(db, query) }
      finally { db.close() }
    })
  }
  return {
    latest: () => read(db => db ? latest(db) : null),
    models: id => read(db => modelRecords(db, id)),
    history: (id, limit = 100) => read(db => history(db, id, limit)),
    metrics: () => read(metrics),
    async exclusive(operation) {
      let lock
      let db
      let files
      let version
      try {
        guardStorage(() => {
          const dir = ensureDirectories(home, root, true)
          files = identity(dir)
          lock = open(dir, 'lock.sqlite', false)
          lock.exec('BEGIN IMMEDIATE')
          db = open(dir, 'runs.sqlite', false)
          ensure(identity(dir) === files, 'STORAGE')
          version = readLedger(db, dataVersion)
        })
        const record = write => guardStorage(() => {
          ensure(identity(ensureDirectories(home, root, false)) === files, 'STORAGE')
          return transaction(db, 'BEGIN IMMEDIATE', () => {
            ensure(dataVersion(db) === version, 'STORAGE')
            return write()
          })
        })
        return await operation({
          recordSelection: (...args) => record(() => recordSelection(db, ...args)),
          confirmModel: (...args) => record(() => confirmModel(db, ...args)),
          latest: () => guardStorage(() => transaction(db, 'BEGIN', () => {
            ensure(dataVersion(db) === version, 'STORAGE')
            return latest(db)
          })),
          commit: (run, event) => guardStorage(() => {
            ensure(identity(ensureDirectories(home, root, false)) === files, 'STORAGE')
            return commit(db, run, event, version)
          })
        })
      } finally {
        try { db?.close() }
        finally { lock?.close() }
      }
    }
  }
}
