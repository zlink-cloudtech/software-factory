import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync, copyFileSync, existsSync, linkSync, readFileSync, readdirSync, renameSync, statSync,
  symlinkSync, unlinkSync, writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { digest } from '../src/identity.mjs'
import { storeFor } from '../src/local/store.mjs'
import { checked, scenario } from './fixture.mjs'

const directory = x => join(x.home, '.software-factory', 'v1', digest(x.root))
const ledger = x => join(directory(x), 'runs.sqlite')
const lock = x => join(directory(x), 'lock.sqlite')
const storage = { code: 'STORAGE' }

async function unavailable(x) {
  assert.throws(x.store.latest, storage)
  assert.throws(x.store.history, storage)
  assert.throws(x.store.metrics, storage)
  await assert.rejects(x.start(), storage)
}

test('an unused store is read-only and scoped to the canonical worktree and home', async t => {
  const x = scenario(t)
  const y = scenario(t)
  assert.equal(x.store.latest(), null)
  assert.deepEqual(x.store.history(), [])
  assert.equal(x.store.metrics().runs, 0)
  assert.equal(existsSync(join(x.home, '.software-factory')), false)
  assert.throws(storeFor(x.root, x.root).latest, storage)
  assert.equal(existsSync(join(x.root, '.software-factory')), false)
  const { run } = await x.start()
  assert.equal(storeFor(x.root, y.home).latest(), null)
  assert.equal(storeFor(y.root, x.home).latest(), null)
  const alias = join(x.temp, 'alias')
  symlinkSync(x.root, alias)
  assert.equal(storeFor(alias, x.home).latest().id, run.id)
  for (const path of [directory(x), dirname(directory(x)), dirname(dirname(directory(x))), lock(x), ledger(x)]) {
    assert.equal(statSync(path).mode & 0o077, 0)
  }
})

test('SQLite opens literal home paths containing spaces, Unicode and URI delimiters', async t => {
  const x = scenario(t)
  const home = join(x.temp, '运行 记录 #?%2F')
  renameSync(x.home, home)
  const store = storeFor(x.root, home)
  await store.exclusive(tx => assert.equal(tx.latest(), null))
  assert.deepEqual(readdirSync(directory({ ...x, home })).sort(), ['lock.sqlite', 'runs.sqlite'])
  assert.equal(storeFor(x.root, home).metrics().runs, 0)
})

test('a private file swapped during first open is never initialized', async t => {
  const x = scenario(t)
  const original = join(x.temp, 'original')
  let exec
  t.mock.method(process.getBuiltinModule('node:sqlite'), 'DatabaseSync', class extends DatabaseSync {
    constructor(file, options) {
      if (!exec) {
        renameSync(file, original)
        writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
      }
      super(file, options)
      exec ??= t.mock.method(this, 'exec')
    }
  })
  await assert.rejects(x.start(), storage)
  assert.equal(exec.mock.callCount(), 0)
  assert.equal(statSync(original).size, 0)
  assert.equal(existsSync(directory(x)), false)
})

test('reads reject permission changes during SQLite open', async t => {
  const x = scenario(t)
  await x.start()
  t.mock.method(process.getBuiltinModule('node:sqlite'), 'DatabaseSync', class extends DatabaseSync {
    constructor(file, options) {
      super(file, options)
      if (file === ledger(x)) chmodSync(file, 0o640)
    }
  })
  assert.throws(x.store.latest, storage)
  assert.equal(statSync(ledger(x)).mode & 0o777, 0o640)
})

test('losing either or both files never turns an occupied worktree into a fresh one', async t => {
  const x = scenario(t)
  const { run } = await x.start()
  for (const files of [[ledger(x)], [lock(x)], [ledger(x), lock(x)]]) {
    const backups = files.map((file, i) => join(x.temp, 'saved-' + i))
    files.forEach((file, i) => renameSync(file, backups[i]))
    const before = readdirSync(directory(x))
    await unavailable(x)
    assert.deepEqual(readdirSync(directory(x)), before)
    backups.forEach((file, i) => renameSync(file, files[i]))
    assert.equal(x.store.latest().id, run.id)
  }
  await assert.rejects(x.start(), { code: 'ACTIVE' })
})

test('a stage cannot commit over missing, replaced or externally changed storage', async t => {
  for (const fault of ['missing lock', 'replaced ledger', 'modified snapshot']) {
    const x = scenario(t)
    await x.start()
    const delegate = x.host.delegate
    const backup = join(x.temp, 'backup')
    x.host.delegate = async ctx => {
      const output = await delegate(ctx)
      if (fault === 'missing lock') renameSync(lock(x), backup)
      if (fault === 'replaced ledger') {
        renameSync(ledger(x), backup)
        copyFileSync(backup, ledger(x))
      }
      if (fault === 'modified snapshot') {
        const db = new DatabaseSync(ledger(x))
        db.exec("UPDATE runs SET snapshot=json_set(snapshot, '$.request', 'modified')")
        db.close()
      }
      return output
    }
    await assert.rejects(x.step(), storage)
    const db = new DatabaseSync(fault === 'replaced ledger' ? backup : ledger(x), { readOnly: true })
    const run = JSON.parse(db.prepare('SELECT snapshot FROM runs').get().snapshot)
    db.close()
    assert.equal(run.revision, 2)
    assert.equal(run.pending.stage, 'product')
    if (fault === 'modified snapshot') assert.equal(run.request, 'modified')
  }
})

test('unsafe permissions, links, corrupt files and unknown versions preserve the evidence', async t => {
  const x = scenario(t)
  await x.start()
  for (const path of [directory(x), ledger(x), lock(x)]) {
    const mode = statSync(path).mode & 0o777
    chmodSync(path, mode | 0o040)
    await unavailable(x)
    chmodSync(path, mode)
  }
  const alias = join(x.temp, 'alias')
  linkSync(ledger(x), alias)
  await unavailable(x)
  unlinkSync(alias)
  const journal = ledger(x) + '-journal'
  symlinkSync(ledger(x), journal)
  await unavailable(x)
  unlinkSync(journal)
  for (const file of [lock(x), ledger(x)]) {
    renameSync(file, alias)
    symlinkSync(alias, file)
    await unavailable(x)
    unlinkSync(file)
    writeFileSync(file, 'damaged', { mode: 0o600 })
    await unavailable(x)
    assert.equal(readFileSync(file, 'utf8'), 'damaged')
    renameSync(alias, file)
  }
  const db = new DatabaseSync(ledger(x))
  db.exec('PRAGMA user_version=999')
  db.close()
  await unavailable(x)
})

test('a ready run requires an intact snapshot and valid details and fingerprints in every round', async t => {
  let checks = 0
  const x = scenario(t, { check: async () => checked(checks++ ? 0 : 1) })
  await x.start()
  for (const stage of ['confirm_spec', 'architect', 'design_review', 'build', 'check', 'repair', 'check', 'review', 'ready']) {
    assert.equal((await x.step()).run.stage, stage)
  }
  const status = () => x.call('factory_status', {}, x.signal)
  assert.equal((await status()).matches, true)
  const db = new DatabaseSync(ledger(x))
  t.after(() => db.close())
  const original = db.prepare('SELECT snapshot, checksum FROM runs').get()
  assert.equal(original.checksum, digest(original.snapshot))
  const update = db.prepare('UPDATE runs SET snapshot=?, checksum=?')
  async function corrupt(change, recalculate = true) {
    const run = JSON.parse(original.snapshot)
    change(run)
    const json = JSON.stringify(run)
    update.run(json, recalculate ? digest(json) : original.checksum)
    await assert.rejects(status(), storage)
    await assert.rejects(x.start(), storage)
    assert.throws(x.store.metrics, storage)
    assert.equal(db.prepare('SELECT snapshot FROM runs').get().snapshot, json)
  }
  await corrupt(run => { run.request = 'another request' }, false)
  for (const i of [0, 1]) {
    await corrupt(run => { run.candidates[i].files[0].path = 'different.js' })
  }
  for (const changes of [{ executable: 1 }, { path: '../outside' }, { digest: 'bad' }]) {
    await corrupt(run => {
      const first = run.candidates[0]
      Object.assign(first.files[0], changes)
      first.check.fingerprint = first.fingerprint = digest(JSON.stringify([run.baseline, first.files]))
    })
  }
  await corrupt(run => { run.candidates[0].check.durationMs = -1 })
  await corrupt(run => { run.candidates[1].review.reviewer = run.candidates[0].writer })
  update.run(original.snapshot, original.checksum)
  assert.equal((await status()).matches, true)
})

test('an incomplete event log cannot be extended', async t => {
  const x = scenario(t)
  await x.start()
  const db = new DatabaseSync(ledger(x))
  assert.throws(() => db.exec('DELETE FROM events'), /append only/)
  db.exec('PRAGMA foreign_keys=OFF; DROP TRIGGER retained_event; DELETE FROM events')
  db.close()
  await unavailable(x)
})

test('orphaned events cannot turn a lost active run into a fresh workspace', async t => {
  const x = scenario(t)
  const { run } = await x.start()
  const db = new DatabaseSync(ledger(x))
  t.after(() => db.close())
  db.exec('PRAGMA foreign_keys=OFF; DELETE FROM runs')
  assert.equal(db.prepare('PRAGMA quick_check(1)').get().quick_check, 'ok')
  const events = db.prepare('SELECT * FROM events').all()
  assert.equal(events[0].run_id, run.id)
  await unavailable(x)
  assert.equal(db.prepare('SELECT count(*) AS n FROM runs').get().n, 0)
  assert.deepEqual(db.prepare('SELECT * FROM events').all(), events)
})

test('a complete latest run cannot hide an event gap in an older run', async t => {
  const x = scenario(t, { confirm: async () => 'allowed-once' })
  const { run } = await x.start()
  await x.step()
  await x.call('factory_close', x.target(), x.signal)
  await x.start()
  assert.equal(x.store.metrics().runs, 2)
  const db = new DatabaseSync(ledger(x))
  db.exec('PRAGMA foreign_keys=OFF; DROP TRIGGER retained_event')
  const result = db.prepare('DELETE FROM events WHERE run_id=? AND revision=2').run(run.id)
  db.close()
  assert.equal(result.changes, 1)
  await unavailable(x)
})

// Synchronize processes with IPC so each contender holds its lock until all
// peers have tried to enter. A child exit also settles a pending message.
function peer(t, x, script) {
  const module = new URL('../src/local/store.mjs', import.meta.url).href
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { once } from 'node:events'
    import { storeFor } from ${JSON.stringify(module)}
    const store = storeFor(...process.argv.slice(1))
    const receive = () => once(process, 'message')
    process.send('ready')
    await receive()
    ${script}
  `, x.root, x.home], { env: x.env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 10000 })
  t.after(() => child.kill())
  const exit = once(child, 'exit').then(([code, signal]) => signal ?? code)
  const message = () => Promise.race([exit, once(child, 'message').then(([value]) => value)])
  const ready = message()
  const send = () => child.send('continue')
  return { ready, send, exit, next() { const result = message(); send(); return result } }
}

test('concurrent first use publishes a complete pair once and competing writers get BUSY', async t => {
  const x = scenario(t)
  const workers = Array.from({ length: 4 }, () => peer(t, x, `
    try {
      await store.exclusive(async tx => {
        process.send(tx.latest() ? 'unexpected run' : 'locked')
        await receive()
      })
    } catch (e) { process.send(e.code) }
  `))
  for (const worker of workers) assert.equal(await worker.ready, 'ready')
  const results = workers.map(worker => worker.next())
  for (let i = 0; i < 50; i++) assert.equal(x.store.latest(), null)
  const states = await Promise.all(results)
  assert.deepEqual([...states].sort(), ['BUSY', 'BUSY', 'BUSY', 'locked'])
  assert.equal(x.store.latest(), null)
  await assert.rejects(x.start(), { code: 'BUSY' })
  workers[states.indexOf('locked')].send()
  for (const worker of workers) assert.equal(await worker.exit, 0)
  assert.deepEqual(readdirSync(dirname(directory(x))), [digest(x.root)])
  assert.equal((await x.start()).run.revision, 1)
})

test('short ledger contention is tolerated and concurrent reads see a consistent event count', async t => {
  const x = scenario(t)
  await x.start()
  const batches = 10
  const writes = 10
  const worker = peer(t, x, `
    import { DatabaseSync } from 'node:sqlite'
    import { setTimeout as delay } from 'node:timers/promises'
    const db = new DatabaseSync(${JSON.stringify(ledger(x))})
    async function hold(sql, state) {
      db.exec(sql)
      process.send(state)
      await receive()
      await delay(100)
      db.exec('COMMIT')
      await receive()
    }
    await hold('BEGIN; SELECT * FROM runs', 'reading')
    await hold('BEGIN EXCLUSIVE', 'writing')
    db.close()
    await store.exclusive(async tx => {
      let run = tx.latest()
      for (let batch = 0; batch < ${batches}; batch++) {
        for (let i = 0; i < ${writes}; i++) run = tx.commit(run, { kind: 'resumed', stage: 'product' })
        process.send(run.revision)
        await receive()
      }
    })
  `)
  assert.equal(await worker.ready, 'ready')
  // Start each short hold when the parent is ready to contend. Advance only
  // after its operation succeeds, so the burst cannot extend the short lock.
  assert.equal(await worker.next(), 'reading')
  worker.send()
  await x.store.exclusive(tx => tx.commit(tx.latest(), { kind: 'resumed', stage: 'product' }))
  assert.equal(await worker.next(), 'writing')
  worker.send()
  let revision = x.store.latest().revision
  assert.equal(revision, 2)

  for (let batch = 1; batch <= batches; batch++) {
    const expected = 2 + batch * writes
    const committed = worker.next()
    for (let i = 0; i < 15; i++) {
      const run = x.store.latest()
      assert.ok(run.revision >= revision && run.revision <= expected)
      revision = run.revision
    }
    assert.equal(await committed, expected)
    revision = x.store.latest().revision
    assert.equal(revision, expected)
    assert.equal(x.store.history(null, 200).length, expected)
  }
  worker.send()
  assert.equal(await worker.exit, 0)
  assert.equal(x.store.latest().revision, 102)
  assert.equal(x.store.history(null, 200).length, 102)
})

test('old testPaths questions remain inspectable and closable without upgrading the run', async t => {
  const x = scenario(t, { confirm: async () => 'allowed-once' })
  await x.start()
  const run = { ...x.store.latest(), schema: 1, stage: 'clarify', plan: null,
    question: { field: 'testPaths', header: 'Tests', text: 'Which test?', options: [] } }
  delete run.specs
  delete run.designs
  delete run.cursor
  const db = new DatabaseSync(ledger(x))
  const snapshot = JSON.stringify(run)
  db.prepare('UPDATE runs SET snapshot=?, checksum=?').run(snapshot, digest(snapshot))
  db.exec('DROP TABLE progress')
  db.close()
  assert.equal(x.store.metrics().active, 1)
  assert.equal(x.store.history().length, 1)
  assert.equal((await x.call('factory_status', {}, x.signal)).question.field, 'testPaths')
  await assert.rejects(x.step(), { code: 'SPEC_REQUIRED' })
  await assert.rejects(x.call('factory_resume', x.target(), x.signal), { code: 'SPEC_REQUIRED' })
  assert.equal((await x.call('factory_close', x.target(), x.signal)).run.stage, 'closed')
  await x.start()
  assert.equal(x.store.latest().schema, 2)
  assert.equal(x.store.history().length, 3)
})
