// One project owns one control database. Every transition, including admission,
// expiration and selection, is serialized across coordinator processes.
import {randomUUID} from 'node:crypto'
import {closeSync, lstatSync, openSync} from 'node:fs'
import {join} from 'node:path'

const schema = `
  CREATE TABLE jobs (
    key TEXT PRIMARY KEY, issue TEXT NOT NULL, state TEXT NOT NULL, priority INTEGER NOT NULL,
    position INTEGER NOT NULL, fence INTEGER NOT NULL DEFAULT 0, token TEXT UNIQUE,
    workerId TEXT, team TEXT, expiresAt INTEGER, result TEXT, reason TEXT,
    needsGrant INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX pending ON jobs(state,priority,position);
  CREATE TABLE grants (key TEXT, generation TEXT, PRIMARY KEY(key,generation)) STRICT;
  CREATE TABLE workers (id TEXT PRIMARY KEY, teams TEXT NOT NULL, lastSeen INTEGER NOT NULL) STRICT;
  CREATE TABLE assignments (id TEXT, name TEXT, last INTEGER NOT NULL, PRIMARY KEY(id,name)) STRICT;
  CREATE TABLE counter (value INTEGER NOT NULL) STRICT;
  INSERT INTO counter VALUES (0);
  PRAGMA application_id = 0x53464331;
  PRAGMA user_version = 1;
`

// A new Ready generation replaces jobs in place. Retain every attached PR
// independently so a revoked one never becomes an unlinked external PR.
const history = `
  CREATE TABLE pr_history (
    number INTEGER NOT NULL, prefix TEXT NOT NULL, key TEXT NOT NULL, fence INTEGER NOT NULL,
    head TEXT NOT NULL, PRIMARY KEY(number,prefix,head)
  ) STRICT;
  INSERT INTO pr_history
    SELECT json_extract(result,'$.pr.number'),substr(key,1,instr(key,'#')),key,fence,json_extract(result,'$.pr.head')
    FROM jobs WHERE json_extract(result,'$.pr.number') IS NOT NULL;
  CREATE TRIGGER keep_pr BEFORE UPDATE ON pr_history BEGIN SELECT raise(ABORT,'append only'); END;
  CREATE TRIGGER retain_pr BEFORE DELETE ON pr_history BEGIN SELECT raise(ABORT,'append only'); END;
  PRAGMA user_version = 2;
`
const prefixOf = key => key.slice(0,key.indexOf('#')+1)

class ControlError extends Error {}
function check(ok, message = 'Invalid scheduler input') {
  if (!ok) throw new ControlError(message)
}
const positive = n => Number.isSafeInteger(n) && n > 0
const name = s => typeof s === 'string' && s.trim() && !/[\u0000-\u001f]/.test(s) && s.length <= 512
const names = a => Array.isArray(a) && a.every(name)
const next = db => db.prepare('UPDATE counter SET value=value+1 RETURNING value').get().value
const rowFor = (db,key) => db.prepare('SELECT * FROM jobs WHERE key=?').get(key)
function item({issue,state,workerId,team,expiresAt,fence,result,reason,needsGrant}) {
  return {issue:JSON.parse(issue),state,workerId,team:JSON.parse(team),expiresAt,fence,
    result:JSON.parse(result),reason,needsGrant:!!needsGrant}
}
function open(dir,readOnly=false) {
  const file = join(dir,'control.db')
  const stat = path => lstatSync(path,{throwIfNoEntry:false})
  check(stat(dir)?.isDirectory(),'Unsafe scheduler directory')
  if (readOnly && !stat(file)) return
  try { if (!readOnly) closeSync(openSync(file,'wx',0o600)) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  for (const suffix of ['','-journal','-wal','-shm']) {
    const info = stat(file + suffix)
    if (info) check(info.isFile() && info.nlink === 1,'Unsafe scheduler database')
  }
  const DatabaseSync = process.getBuiltinModule('node:sqlite')?.DatabaseSync
  check(DatabaseSync,'Scheduler requires Node.js 22.13+ with node:sqlite')
  return new DatabaseSync(file,{readOnly})
}

// Chat queries must not claim work, expire leases or initialize a scheduler.
export function jobProgress(store,key) {
  const db = open(store.dir,true)
  if (!db) return
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    const row = db.prepare('SELECT state,result FROM jobs WHERE key=?').get(key)
    if (row) return {state:row.state,pr:JSON.parse(row.result)?.pr?.number}
  } finally { db.close() }
}

// Read the selected jobs in one snapshot, even when thousands of tickets
// share the same project. Never expose the rest of a scheduler result.
export function boardProgressByKey(store,keys) {
  const progress = new Map()
  const db = open(store.dir,true)
  if (!db) return progress
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN')
    const query = db.prepare(`SELECT state, json_extract(result,'$.id') AS id,
      json_extract(result,'$.pr.number') AS pr FROM jobs WHERE key=? AND json_valid(result)`)
    for (const key of keys) {
      const row = query.get(key)
      if (row) progress.set(key, {id:row.id,state:row.state,pr:row.pr})
    }
    db.exec('COMMIT')
    return progress
  } finally { db.close() }
}

export function boardProgress(store,key) {
  return boardProgressByKey(store,[key]).get(key)
}

export function workerTeams(teams) {
  check(Array.isArray(teams) && teams.length && new Set(teams.map(t=>t.name)).size === teams.length)
  return teams.map(({name:label,agent,capacity,capabilities=[]})=>{
    check(name(label) && name(agent) && names(capabilities) && positive(capacity))
    return {name:label,agent,capacity,capabilities}
  })
}

export function candidateJSON(result) {
  check(result && typeof result === 'object' && !Array.isArray(result) && Object.keys(result).length,'Invalid candidate')
  const json = JSON.stringify(result)
  check(json?.startsWith('{') && json !== '{}' && Buffer.byteLength(json) < 1024*1024,'Invalid candidate')
  check(!Object.hasOwn(JSON.parse(json),'pr'),'Untrusted PR receipt')
  return json
}

export function scheduler(store,{now=Date.now,leaseMs=120000,workerTtlMs=leaseMs}={}) {
  check(positive(leaseMs) && positive(workerTtlMs))
  function transaction(fn) {
    let db
    try {
      db = open(store.dir)
      db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE')
      const {application_id} = db.prepare('PRAGMA application_id').get()
      const {user_version} = db.prepare('PRAGMA user_version').get()
      if (!application_id && !user_version && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) db.exec(schema)
      else check(application_id === 0x53464331 && [1,2].includes(user_version),'Unsupported control database')
      if (user_version < 2) db.exec(history)
      const at = now()
      check(Number.isSafeInteger(at))
      db.prepare(`UPDATE jobs SET state='quarantined',reason='expired',token=NULL
        WHERE state='leased' AND expiresAt<=?`).run(at)
      const result = fn(db,at)
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (error instanceof ControlError) throw error
      throw new ControlError('Scheduler transaction failed')
    } finally { db?.close() }
  }

  function upsert(issue) {
    const {key,revision,generation,priority,ready,dependsOn=[],capabilities=[],team} = issue
    check(name(key) && name(revision) && (name(generation) || (!ready && !generation)) &&
      [0,1,2,3].includes(priority) && typeof ready === 'boolean' && names(dependsOn) &&
      names(capabilities) && (!team || name(team)) && typeof issue.title === 'string' && typeof issue.body === 'string')
    return transaction(db=>{
      const row = rowFor(db,key)
      const old = row && JSON.parse(row.issue)
      const changed = !old || generation !== old.generation
      // Closing an issue removes its grant in source snapshots. Keep verified
      // completion available for dependents and never reopen a terminal grant.
      if (row && ['done','cancelled'].includes(row.state) && (!changed || !ready)) return item(row)
      if (row?.state === 'quarantined' && !changed && !ready && old.revision === revision) return item(row)
      // Older authorization events may be replayed by a later source scan.
      if (changed && generation && !db.prepare('INSERT OR IGNORE INTO grants VALUES (?,?)').run(key,generation).changes)
        return item(row)
      const state = ready ? 'queued' : 'held'
      const data = JSON.stringify(issue)
      const drift = !changed && generation && old.revision !== revision
      const uncertain = row && (['leased','candidate'].includes(row.state) ||
        (row.state === 'quarantined' && row.workerId))
      if (drift || (uncertain && (changed || !ready))) {
        // Never replace work that might still be running, even on a new grant.
        db.prepare(`UPDATE jobs SET issue=?,priority=?,state='quarantined',token=NULL,reason=?,
          needsGrant=?,fence=? WHERE key=?`).run(data,priority,drift?'revision':'authorization',
          drift || !generation ? 1 : changed ? 0 : row.needsGrant,next(db),key)
      } else if (changed) {
        db.prepare(`INSERT OR REPLACE INTO jobs(key,issue,state,priority,position)
          VALUES (?,?,?,?,?)`).run(key,data,state,priority,next(db))
      } else if (['queued','held'].includes(row.state)) {
        db.prepare('UPDATE jobs SET issue=?,priority=?,state=?,position=? WHERE key=?')
          .run(data,priority,state,row.state !== state ? next(db) : row.position,key)
      }
      return item(rowFor(db,key))
    })
  }

  function register({id,teams}) {
    check(name(id))
    const options = workerTeams(teams)
    return transaction((db,at)=>{
      db.prepare('INSERT OR REPLACE INTO workers VALUES (?,?,?)').run(id,JSON.stringify(options),at)
      return {id,teams:options,lastSeen:at}
    })
  }
  function workers() {
    return transaction((db,at)=>db.prepare('SELECT * FROM workers ORDER BY id').all().map(row=>({
      ...row,teams:JSON.parse(row.teams),online:row.lastSeen > at-workerTtlMs
    })))
  }
  function claim(id,expectedBase) {
    return transaction((db,at)=>{
      check(db.prepare('UPDATE workers SET lastSeen=? WHERE id=?').run(at,id).changes,'Unregistered worker')
      const slots = db.prepare(`SELECT w.id,t.value AS team,coalesce(a.last,0) AS last,
        (SELECT count(*) FROM jobs j WHERE j.state='leased' AND j.workerId=w.id
          AND json_extract(j.team,'$.name')=json_extract(t.value,'$.name')) AS used
        FROM workers w JOIN json_each(w.teams) t LEFT JOIN assignments a
          ON w.id=a.id AND json_extract(t.value,'$.name')=a.name
        WHERE w.lastSeen>?`).all(at-workerTtlMs)
        .map(s=>({...s,team:JSON.parse(s.team)})).filter(s=>s.used<s.team.capacity)
        .sort((a,b)=>a.used/a.team.capacity-b.used/b.team.capacity || a.last-b.last ||
          a.id.localeCompare(b.id) || a.team.name.localeCompare(b.team.name))
      if (!slots.some(s=>s.id === id)) return null
      const jobs = db.prepare(`SELECT key,issue FROM jobs WHERE state='queued' AND NOT EXISTS (
        SELECT 1 FROM json_each(jobs.issue,'$.dependsOn') d
        WHERE NOT EXISTS (SELECT 1 FROM jobs p WHERE p.key=d.value AND p.state='done')
      ) ORDER BY priority,position`).all()
      for (const job of jobs) {
        const {team,capabilities=[],base} = JSON.parse(job.issue)
        if (expectedBase && base!==expectedBase) continue
        const slot = slots.find(s=>(!team || team === s.team.name) &&
          capabilities.every(c=>s.team.capabilities.includes(c)))
        if (slot?.id !== id) continue
        const fence = next(db), token = randomUUID()
        db.prepare(`UPDATE jobs SET state='leased',token=?,workerId=?,team=?,expiresAt=?,fence=?
          WHERE key=?`).run(token,id,JSON.stringify(slot.team),at+leaseMs,fence,job.key)
        db.prepare('INSERT OR REPLACE INTO assignments VALUES (?,?,?)').run(id,slot.team.name,fence)
        return {...item(rowFor(db,job.key)),token,leaseMs}
      }
      return null
    })
  }
  function transition(id,token,state,result=null) {
    const updated = transaction((db,at)=>{
      const row = db.prepare("SELECT key FROM jobs WHERE state='leased' AND workerId=? AND token=?").get(id,token)
      if (!row) return null // Commit expiration before reporting the stale lease.
      db.prepare('UPDATE workers SET lastSeen=? WHERE id=?').run(at,id)
      if (state === 'leased') {
        db.prepare('UPDATE jobs SET expiresAt=? WHERE key=?').run(at+leaseMs,row.key)
        return {expiresAt:at+leaseMs}
      }
      db.prepare('UPDATE jobs SET state=?,token=NULL,result=?,reason=? WHERE key=?')
        .run(state,result,state === 'quarantined' ? 'uncertain' : null,row.key)
      return item(rowFor(db,row.key))
    })
    check(updated,'Stale lease')
    return updated
  }
  // Only the local coordinator can attach an independently verified receipt.
  function attach(key,fence,{number,url,head}) {
    check(positive(number) && name(url) && name(head),'Invalid PR receipt')
    return transaction(db=>{
      const row = rowFor(db,key)
      check(row?.state === 'candidate' && row.fence === fence,'Stale candidate')
      const result = JSON.parse(row.result)
      if (result.pr) {
        check(result.pr.number === number && result.pr.url === url && result.pr.head === head,'PR receipt conflict')
        return item(row)
      }
      check(!result.head || result.head === head,'PR head mismatch')
      const prefix = prefixOf(key)
      check(!db.prepare('SELECT 1 FROM pr_history WHERE number=? AND prefix=?').get(number,prefix),'PR already owned')
      db.prepare('INSERT INTO pr_history VALUES (?,?,?,?,?)').run(number,prefix,key,fence,head)
      result.pr = {number,url,head}
      db.prepare('UPDATE jobs SET result=? WHERE key=?').run(JSON.stringify(result),key)
      return item(rowFor(db,key))
    })
  }
  function ownedPR(number,prefix=null) {
    check(positive(number) && (prefix === null || typeof prefix === 'string'))
    return transaction(db=>!!db.prepare('SELECT 1 FROM pr_history WHERE number=? AND (? IS NULL OR prefix=?)')
      .get(number,prefix,prefix))
  }
  function repaired(key,fence,previousHead,head) {
    check(typeof head === 'string' && /^[a-f0-9]{40}$/.test(head) && previousHead !== head,'Invalid repair head')
    return transaction(db=>{
      const row = rowFor(db,key)
      check(row?.state === 'candidate' && row.fence === fence,'Stale candidate')
      const result = JSON.parse(row.result)
      check(result.pr && result.pr.head === previousHead,'PR head mismatch')
      const added = db.prepare('INSERT OR IGNORE INTO pr_history VALUES (?,?,?,?,?)')
        .run(result.pr.number,prefixOf(key),key,fence,head)
      check(added.changes,'Repeated repair head')
      // Preserve the original worker package and its check and review digests.
      result.pr.head = head
      db.prepare('UPDATE jobs SET result=? WHERE key=?').run(JSON.stringify(result),key)
      return item(rowFor(db,key))
    })
  }
  function markPublished(key,fence) {
    return transaction(db=>{
      const row = rowFor(db,key)
      check(row?.state==='candidate' && row.fence===fence,'Stale receipt')
      const result = JSON.parse(row.result)
      check(result.pr,'Missing PR')
      result.pr.published = true
      db.prepare('UPDATE jobs SET result=? WHERE key=?').run(JSON.stringify(result),key)
    })
  }
  function reconcile(key,action,fence) {
    return transaction(db=>{
      const row = rowFor(db,key)
      check(row && row.fence === fence && ['quarantined','candidate'].includes(row.state),'Stale reconciliation')
      if (action === 'retry') {
        check(!JSON.parse(row.result)?.pr,'PR already attached')
        check(!row.needsGrant && JSON.parse(row.issue).ready,'New authorization required')
        db.prepare(`UPDATE jobs SET state='queued',workerId=NULL,team=NULL,result=NULL,
          reason=NULL,expiresAt=NULL,position=? WHERE key=?`).run(next(db),key)
      } else {
        check(action === 'cancel' || (action === 'done' && row.state === 'candidate'),'Invalid reconciliation')
        db.prepare('UPDATE jobs SET state=? WHERE key=?').run(action === 'done' ? 'done' : 'cancelled',key)
      }
      return item(rowFor(db,key))
    })
  }
  return {upsert,register,workers,claim,reconcile,attach,ownedPR,repaired,markPublished,
    list:()=>transaction(db=>db.prepare('SELECT * FROM jobs ORDER BY priority,position').all().map(item)),
    heartbeat:(id,token)=>transition(id,token,'leased'),
    quarantine:(id,token)=>transition(id,token,'quarantined'),
    hold:(key,fence)=>transaction(db=>{
      const row = rowFor(db,key)
      check(row?.state==='candidate' && row.fence===fence && !JSON.parse(row.result).pr,'Stale candidate')
      db.prepare("UPDATE jobs SET state='quarantined',reason='verification' WHERE key=?").run(key)
    }),
    complete:(id,token,result)=>transition(id,token,'candidate',candidateJSON(result))}
}
