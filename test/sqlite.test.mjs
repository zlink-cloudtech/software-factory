import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sqlite } from '../src/adapters/sqlite.mjs'

const DatabaseSync = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync
const run = promisify(execFile)
const item = {id:'ONE', state:'queued', attempt:0, body:"private ' ? 正文", dependsOn:[]}
const queued = {at:'2026-01-01T00:00:00.000Z', stage:'queued'}

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'factory-sqlite-'))
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}))
  return {dir, file:join(dir, 'state.db')}
}

function sql(store, query) {
  const db = new DatabaseSync(store.file)
  try { db.exec(query) } finally { db.close() }
}

test('missing storage stays absent on reads', t => {
  const store = fixture(t)
  if (!DatabaseSync) {
    assert.throws(() => sqlite.init(store), /Node.js 22\.13/)
    return
  }
  assert.deepEqual(sqlite.list(store), [])
  assert.deepEqual(sqlite.events(store, item.id), [])
  assert.throws(() => sqlite.get(store, item.id), {code:'ENOENT'})
  assert.throws(() => sqlite.save(store, item), {code:'ENOENT'})
  assert.throws(() => sqlite.backup(store, join(store.dir, 'missing')), {code:'ENOENT'})
  assert.deepEqual(fs.readdirSync(store.dir), [])
})

const check = DatabaseSync ? test : test.skip

check('tickets retain raw content and events are append-only across attempts', t => {
  const store = fixture(t)
  sqlite.save(store, item, true, queued)
  sqlite.init(store)
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600)
  assert.deepEqual(sqlite.list(store), [item])
  assert.throws(() => sqlite.save(store, {...item, body:'changed'}, true, queued), {code:'EEXIST'})
  assert.throws(() => sqlite.save(store, {...item, id:'absent'}), {code:'ENOENT'})
  const active = {...item, state:'running', attempt:1}
  const start = {...queued, stage:'start', round:2}
  sqlite.save(store, active, false, start)
  sqlite.save(store, active)
  assert.throws(() => sql(store, 'UPDATE events SET attempt = 99'), /append only/)
  assert.throws(() => sql(store, 'DELETE FROM events'), /append only/)
  const before = fs.statSync(store.file).mtimeMs
  assert.deepEqual(sqlite.get(store, item.id), active)
  assert.deepEqual(sqlite.events(store, item.id), [{...queued, attempt:0}, {...start, attempt:1}])
  assert.deepEqual(sqlite.events(store, "x' OR 1=1 --"), [])
  assert.equal(fs.statSync(store.file).mtimeMs, before)
  assert.deepEqual(fs.readdirSync(store.dir), ['state.db'])
})

check('case variants cannot share an evidence directory or update the original ticket', t => {
  const store = fixture(t)
  const alias = {...item, id:item.id.toLowerCase(), body:'different'}
  sqlite.save(store, item, true, queued)
  assert.throws(() => sqlite.save(store, alias, true, queued), {code:'EEXIST'})
  assert.throws(() => sqlite.save(store, alias, false, queued), {code:'ENOENT'})
  assert.throws(() => sqlite.get(store, alias.id), {code:'ENOENT'})
  assert.deepEqual(sqlite.events(store, alias.id), [])
  assert.deepEqual(sqlite.list(store), [item])
  assert.deepEqual(sqlite.events(store, item.id), [{...queued, attempt:0}])
  const target = fixture(t)
  assert.throws(() => sqlite.importRecords(target, [item, alias]), {code:'EEXIST'})
  assert.deepEqual(sqlite.list(target), [])
})

check('an event insert failure rolls back the ticket and masks private database errors', t => {
  const store = fixture(t)
  sqlite.save(store, item, true, queued)
  assert.throws(() => sqlite.save(store, item, false, {...queued, body:item.body}), /Invalid SQLite event/)
  sql(store, "CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT raise(ABORT, 'private'); END")
  assert.throws(() => sqlite.save(store, {...item, state:'done'}, false, {...queued, stage:'done'}),
    error => error.code === 'ESTORAGE' && !error.message.includes('private'))
  assert.deepEqual(sqlite.get(store, item.id), item)
  assert.deepEqual(sqlite.events(store, item.id), [{...queued, attempt:0}])
})

check('import requires an empty database and rolls back duplicate tickets and orphan events', t => {
  const store = fixture(t)
  const first = {id:item.id, attempt:0, event:queued}
  const second = {...item, id:'TWO'}
  assert.throws(() => sqlite.importRecords(store, [item, item]), {code:'EEXIST'})
  assert.deepEqual(sqlite.list(store), [])
  assert.throws(() => sqlite.importRecords(store, [item], [first, {...first, id:'unknown'}]))
  assert.deepEqual(sqlite.list(store), [])
  assert.deepEqual(sqlite.events(store, item.id), [])
  sqlite.importRecords(store, [item, second], [first])
  assert.throws(() => sqlite.importRecords(store, [{...item, id:'THREE'}]), {code:'EEXIST'})
  assert.deepEqual(sqlite.list(store), [item, second])
  assert.deepEqual(sqlite.events(store, item.id), [{...queued, attempt:0}])
  assert.deepEqual(sqlite.events(store, second.id), [])
})

check('backup publishes one private, independently readable snapshot and refuses overwrite', t => {
  const store = fixture(t)
  const copy = fixture(t)
  sqlite.save(store, item, true, queued)
  assert.throws(() => sqlite.backup(store, store.file + '-journal'), /Unsafe/)
  sqlite.backup(store, copy.file)
  sqlite.save(store, {...item, state:'running', attempt:1}, false, {...queued, stage:'start'})
  assert.throws(() => sqlite.backup(store, copy.file), {code:'EEXIST'})
  assert.equal(fs.statSync(copy.file).mode & 0o777, 0o600)
  assert.deepEqual(sqlite.list(copy), [item])
  assert.deepEqual(sqlite.events(copy, item.id), [{...queued, attempt:0}])
  assert.deepEqual(fs.readdirSync(copy.dir), ['state.db'])
})

check('schema guard protects unrelated databases and unknown versions', t => {
  for (const query of ['CREATE TABLE unrelated(id TEXT)', 'PRAGMA user_version = 2']) {
    const store = fixture(t)
    sql(store, query)
    const before = fs.readFileSync(store.file)
    assert.throws(() => sqlite.init(store), /schema version/)
    assert.throws(() => sqlite.list(store), /schema version/)
    assert.deepEqual(fs.readFileSync(store.file), before)
  }
})

check('database, directory, journal and backup links are rejected without touching their targets', t => {
  const store = fixture(t)
  const target = fixture(t)
  sqlite.init(target)
  const before = fs.readFileSync(target.file)
  fs.symlinkSync(target.dir, join(store.dir, 'alias'))
  assert.throws(() => sqlite.list({dir:join(store.dir, 'alias')}), /Unsafe/)
  fs.symlinkSync(target.file, store.file)
  assert.throws(() => sqlite.init(store), /Unsafe/)
  assert.throws(() => sqlite.backup(target, store.file), {code:'EEXIST'})
  fs.unlinkSync(store.file)
  sqlite.init(store)
  for (const suffix of ['-journal','-wal','-shm']) {
    fs.symlinkSync(target.file, store.file + suffix)
    assert.throws(() => sqlite.save(store, item, true), /Unsafe/)
    fs.unlinkSync(store.file + suffix)
  }
  assert.deepEqual(fs.readFileSync(target.file), before)
})

check('concurrent producers create each id and its event exactly once', async t => {
  const store = fixture(t)
  const script = `
    import {sqlite} from '${new URL('../src/adapters/sqlite.mjs', import.meta.url).href}'
    const store = {dir:process.argv[1]}
    for (const id of ['same', process.argv[2]]) {
      try { sqlite.save(store, {id, attempt:0}, true, ${JSON.stringify(queued)}) }
      catch (error) { if (id !== 'same' || error.code !== 'EEXIST') throw error }
    }
  `
  const ids = ['A','B','C','D']
  await Promise.all(ids.map(id => run(process.execPath, ['--input-type=module', '-e', script, store.dir, id])))
  assert.deepEqual(sqlite.list(store).map(record => record.id).sort(), [...ids, 'same'])
  for (const id of [...ids, 'same']) assert.deepEqual(sqlite.events(store, id), [{...queued, attempt:0}])
})
