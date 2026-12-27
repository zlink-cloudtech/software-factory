import * as fs from 'node:fs'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {sqlite} from './adapters/sqlite.mjs'
import {storage,readTickets,maintenance,register,withWriter} from './storage.mjs'
import {importActivity,roomActivity} from './activity.mjs'

const dbFiles = new Set(['state.db','state.db-wal','state.db-shm','state.db-journal'])
function digest(path) {
  const hash = createHash('sha256')
  const fd = fs.openSync(path,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const buf = Buffer.allocUnsafe(65536)
    let n
    while ((n = fs.readSync(fd,buf,0,buf.length))) hash.update(buf.subarray(0,n))
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}

// Take two inventories around the copy. Fail closed on active leases, changed
// evidence or links. No path from the database or a manifest controls the copy.
function inventory(dir,prefix='',result=new Map()) {
  for (const name of fs.readdirSync(join(dir,prefix))) {
    const key = join(prefix,name)
    const file = join(dir,key)
    const info = fs.lstatSync(file)
    if (!prefix && name.includes('.lock')) throw Error('Stop active coordinators before storage maintenance')
    if (info.isDirectory()) inventory(dir,key,result)
    else if (info.isFile() && info.nlink === 1) result.set(key,digest(file))
    else throw Error('Unsafe storage entry')
  }
  return result
}

function copy(source,destination,manifest,migrating) {
  for (const [key,hash] of manifest) {
    if (source.provider === 'sqlite' && dbFiles.has(key)) continue
    if (migrating && (key === 'project.json' || dbFiles.has(key))) throw Error('Reserved storage file')
    if (migrating && key.startsWith('queue/')) {
      if (!/^queue\/[^/]+\.json$/.test(key)) throw Error('Unfinished queue write')
      continue
    }
    const file = join(destination,key)
    fs.mkdirSync(join(file,'..'),{recursive:true,mode:0o700})
    fs.copyFileSync(join(source.dir,key),file,fs.constants.COPYFILE_EXCL)
    fs.chmodSync(file,0o600)
    if (digest(file) !== hash) throw Error('Evidence verification failed')
  }
}

function consistent(source,manifest) {
  if (!isDeepStrictEqual(inventory(source.dir),manifest)) throw Error('Storage changed during copy')
}

export function describe(store) {
  const {provider,id,name,home,dir} = store
  const initialized = provider === 'files' || !!id
  return {provider,id,name,home,dir:initialized ? dir : null,tickets:initialized ? readTickets(store).length : 0,
    activity:initialized ? roomActivity(store).length : 0}
}

function migrate(source,next) {
  const manifest = inventory(source.dir)
  const tickets = readTickets(source)
  const known = new Set(tickets.map(t=>t.id))
  const events = []
  copy(source,next.dir,manifest,true)
  const paths = [...manifest.keys()].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}))
  for (const key of paths) {
    const match = /^runs\/([^/]+)\/([1-9]\d*)\/(events|room)\.jsonl$/.exec(key)
    if (!match) continue
    const [,id,number,type] = match
    if (type === 'room') {
      if (fs.statSync(join(source.dir,key)).size) importActivity(next,join(source.dir,'runs',id,number))
    } else if (known.has(id)) {
      for (const line of fs.readFileSync(join(next.dir,key),'utf8').split('\n')) {
        if (!line.trim()) continue
        let event
        try { event = JSON.parse(line) } catch { throw Error('Invalid legacy event') }
        events.push({id,attempt:Number(number),event})
      }
    }
  }
  sqlite.importRecords(next,tickets,events)
  if (!isDeepStrictEqual(readTickets(next),tickets)) throw Error('Ticket verification failed')
  for (const {id} of tickets) {
    const expected = events.filter(e=>e.id === id).map(({event,attempt})=>({...event,attempt}))
    if (!isDeepStrictEqual(sqlite.events(next,id),expected)) throw Error('History verification failed')
  }
  consistent(source,manifest)
}

function backup(store) {
  const parent = join(store.home,'backups')
  fs.mkdirSync(parent,{recursive:true,mode:0o700})
  if (!fs.lstatSync(parent).isDirectory()) throw Error('Unsafe backup directory')
  const dir = fs.mkdtempSync(join(parent,'.stage-'))
  try {
    const manifest = inventory(store.dir)
    copy(store,dir,manifest,false)
    if (store.provider === 'sqlite') sqlite.backup(store,join(dir,'state.db'))
    const snapshot = {...store,dir}
    const tickets = readTickets(store)
    if (!isDeepStrictEqual(tickets,readTickets(snapshot))) throw Error('Snapshot verification failed')
    if (store.provider === 'sqlite') for (const {id} of tickets) {
      if (!isDeepStrictEqual(sqlite.events(store,id),sqlite.events(snapshot,id))) throw Error('History verification failed')
    }
    consistent(store,manifest)
    const destination = join(parent,(store.id ?? 'legacy')+'-'+Date.now()+'-'+randomUUID())
    fs.renameSync(dir,destination)
    return {backup:destination,provider:store.provider,tickets:tickets.length,files:manifest.size}
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
}

export function administer(root,action,input) {
  if (action === 'status') return describe(storage(root))
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) throw Error('Workers cannot administer storage')
  if (action === 'import-room') {
    const store = storage(root,{create:true})
    return withWriter(store,()=>importActivity(store,input))
  }
  const base = storage(root)
  return maintenance(base,()=>{
    const source = storage(root)
    if (action === 'migrate') {
      if (source.id) return {...describe(source),migrated:false}
      const legacy = source.provider === 'files'
      const next = register(source,legacy ? target=>migrate(source,target) : null)
      return {...describe(next),migrated:legacy}
    }
    if (action === 'backup' && (source.id || source.provider === 'files')) return backup(source)
    throw Error('No initialized storage')
  })
}
