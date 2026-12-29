import * as fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const version = 1
const application = 0x53465131 // SFQ1
const schema = `
  CREATE TABLE tickets (
    id TEXT PRIMARY KEY,
    record TEXT NOT NULL CHECK (json_valid(record) AND json_extract(record, '$.id') IS id)
  ) STRICT;
  -- IDs are ASCII. Reserve case variants for filesystems where their run
  -- directories alias, while keeping reads and updates case-sensitive.
  CREATE UNIQUE INDEX ticket_paths ON tickets(id COLLATE NOCASE);
  CREATE TABLE events (
    seq INTEGER PRIMARY KEY,
    ticket_id TEXT NOT NULL REFERENCES tickets(id),
    attempt INTEGER NOT NULL CHECK (attempt >= 0),
    event TEXT NOT NULL CHECK (json_valid(event))
  ) STRICT;
  CREATE INDEX ticket_history ON events(ticket_id, seq);
  CREATE TRIGGER keep_event BEFORE UPDATE ON events BEGIN SELECT raise(ABORT, 'append only'); END;
  CREATE TRIGGER retain_event BEFORE DELETE ON events BEGIN SELECT raise(ABORT, 'append only'); END;
  PRAGMA application_id = ${application};
  PRAGMA user_version = ${version};
`

class StorageError extends Error {
  constructor(message, code = 'ESTORAGE') {
    super(message)
    this.code = code
  }
}
const missing = () => new StorageError('SQLite record not found', 'ENOENT')
const duplicate = () => new StorageError('SQLite record already exists', 'EEXIST')
const stat = file => fs.lstatSync(file, {throwIfNoEntry:false})

// The caller owns the private project directory. Check SQLite's companion
// paths too, including dangling symlinks, before passing a filename to SQLite.
function inspect(file, destination = false) {
  const parent = stat(dirname(file))
  if (parent && !parent.isDirectory()) throw new StorageError('Unsafe SQLite directory')
  const companions = ['-journal','-wal','-shm'].map(suffix => stat(file + suffix))
  const entry = stat(file)
  if (destination && entry) throw duplicate()
  if (destination && /-(journal|wal|shm)$/i.test(file)) throw new StorageError('Unsafe SQLite backup path')
  for (const info of [entry, ...companions]) {
    if (info && (!entry || !info.isFile() || info.nlink !== 1)) throw new StorageError('Unsafe SQLite file')
  }
  return entry
}

function reserve(file) {
  fs.closeSync(fs.openSync(file, 'wx', 0o600))
}

function reserveOrJoin(file) {
  try { reserve(file) }
  catch (error) { if (error.code !== 'EEXIST' || !inspect(file)) throw error }
}

function databaseType() {
  const DatabaseSync = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync
  if (!DatabaseSync) throw new StorageError('SQLite storage requires Node.js 22.13+ with node:sqlite')
  return DatabaseSync
}

function access(store, mode, operation, empty) {
  const DatabaseSync = databaseType()
  const file = resolve(store.dir, 'state.db')
  const write = mode === 'write' || mode === 'update'
  let db
  try {
    if (!inspect(file)) {
      if (mode !== 'write') {
        if (empty) return empty
        throw missing()
      }
      reserveOrJoin(file)
    }
    db = new DatabaseSync(file, {readOnly:!write})
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON')
    // Serialize initialization, import and updates across processes. VACUUM
    // INTO opens its own read transaction and cannot run inside another one.
    if (write) db.exec('BEGIN IMMEDIATE')
    else if (mode === 'read') db.exec('BEGIN')
    const {user_version} = db.prepare('PRAGMA user_version').get()
    const {application_id} = db.prepare('PRAGMA application_id').get()
    if (mode === 'write' && !user_version && !application_id && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      // Leave an initialized, readable empty database if the first batch fails.
      db.exec(schema + 'COMMIT; BEGIN IMMEDIATE')
    } else if (user_version !== version || application_id !== application) {
      throw new StorageError('Unsupported SQLite schema version or application')
    }
    const result = operation(db)
    if (mode !== 'backup') db.exec('COMMIT')
    return result
  } catch (error) {
    if (error instanceof StorageError) throw error
    // JSON parse failures and errors from altered schemas may contain private data.
    throw new StorageError('SQLite storage operation failed')
  } finally {
    db?.close() // SQLite rolls back any uncommitted transaction on close.
  }
}

// Use a dedicated database only for its process-owned writer lock. There is
// no schema or data to update, and the file must keep the same inode.
export function withSQLiteMutex(file,busy,operation) {
  const DatabaseSync = databaseType()
  if (!inspect(file)) reserveOrJoin(file)
  const db = new DatabaseSync(file)
  try {
    try { db.exec('BEGIN IMMEDIATE') }
    catch (error) {
      if (error.code === 'ERR_SQLITE_ERROR' && error.errcode === 5) throw busy // SQLITE_BUSY
      throw error
    }
    return operation()
  } finally { db.close() }
}

function decode({id, record}) {
  const item = JSON.parse(record)
  if (item?.id !== id) throw new StorageError('Invalid SQLite ticket')
  return item
}

function put(db, item, create) {
  const record = JSON.stringify(item)
  if (create) {
    const query = 'INSERT INTO tickets(id, record) VALUES (?, ?) ON CONFLICT DO NOTHING'
    if (!db.prepare(query).run(item.id, record).changes) throw duplicate()
  } else if (!db.prepare('UPDATE tickets SET record = ? WHERE id = ?').run(record, item.id).changes) {
    throw missing()
  }
}

function append(db, id, attempt, event) {
  if (!Number.isSafeInteger(attempt) || attempt < 0 || typeof event?.at !== 'string' || !event.at ||
      typeof event.stage !== 'string' || !event.stage || Object.hasOwn(event, 'body')) {
    throw new StorageError('Invalid SQLite event')
  }
  db.prepare('INSERT INTO events(ticket_id, attempt, event) VALUES (?, ?, ?)').run(id, attempt, JSON.stringify(event))
}

export const sqlite = {
  init(store) {
    access(store, 'write', () => {})
  },
  list(store) {
    return access(store, 'read', db => db.prepare('SELECT id, record FROM tickets').all().map(decode), [])
  },
  get(store, id) {
    return access(store, 'read', db => {
      const row = db.prepare('SELECT id, record FROM tickets WHERE id = ?').get(id)
      if (!row) throw missing()
      return decode(row)
    })
  },
  save(store, item, create = false, event = undefined) {
    return access(store, create ? 'write' : 'update', db => {
      put(db, item, create)
      if (event !== undefined) append(db, item.id, item.attempt, event)
      return item
    })
  },
  events(store, id) {
    return access(store, 'read', db => {
      const query = 'SELECT attempt, event FROM events WHERE ticket_id = ? ORDER BY seq'
      return db.prepare(query).all(id).map(({attempt,event}) => ({...JSON.parse(event), attempt}))
    }, [])
  },
  attemptEvents(store, tickets) {
    return access(store, 'read', db => {
      const query = db.prepare('SELECT event FROM events WHERE ticket_id = ? AND attempt = ? ORDER BY seq')
      const events = new Map()
      for (const {id, attempt} of tickets) {
        events.set(id, query.all(id, attempt).map(row => JSON.parse(row.event)))
      }
      return events
    }, new Map())
  },
  importRecords(store, items, events = []) {
    access(store, 'write', db => {
      if (db.prepare('SELECT 1 FROM tickets LIMIT 1').get()) throw duplicate()
      for (const item of items) put(db, item, true)
      for (const {id, attempt, event} of events) append(db, id, attempt, event)
    })
  },
  backup(store, destination) {
    access(store, 'backup', db => {
      const target = resolve(destination)
      inspect(target, true)
      const dir = fs.mkdtempSync(join(dirname(target), '.backup-'))
      try {
        const temp = join(dir, 'state.db')
        reserve(temp)
        db.prepare('VACUUM INTO ?').run(temp)
        fs.linkSync(temp, target) // publish a complete snapshot without replacing an existing file
      } finally { fs.rmSync(dir, {recursive:true, force:true}) }
    })
  },
}
