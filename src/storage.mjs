// A local checkout owns only a pointer. Registry entries never supply filesystem paths.
import * as fs from 'node:fs'
import {join, resolve, dirname, basename, isAbsolute, sep} from 'node:path'
import {homedir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {sqlite} from './adapters/sqlite.mjs'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const stat = file => fs.lstatSync(file,{throwIfNoEntry:false})
export function validId(id) {
  if (typeof id !== 'string' || !/^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i.test(id)) throw Error('Invalid ticket id')
  return id
}

function directory(dir,create=false) {
  if (create) fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const entry = stat(dir)
  if (entry && !entry.isDirectory()) throw Error('Not a real directory: '+dir)
  return !!entry
}

function read(file) {
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.nlink !== 1) throw Error('Unsafe storage record')
  return JSON.parse(fs.readFileSync(file,'utf8'))
}

function publish(file,data,create) {
  const temp = file+'.'+randomUUID()
  fs.writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600,flush:true})
  try {
    if (create) fs.linkSync(temp,file)
    else fs.renameSync(temp,file)
  } finally { fs.rmSync(temp,{force:true}) }
}

const record = (store,id) => join(store.dir,'queue',validId(id)+'.json')
const files = {
  list(store) {
    const q = join(store.dir,'queue')
    if (!directory(q)) return []
    return fs.readdirSync(q).filter(f=>f.endsWith('.json')).map(f=>files.get(store,f.slice(0,-5)))
  },
  get(store,id) {
    directory(join(store.dir,'queue'))
    const item = read(record(store,id))
    if (item.id !== id) throw Error('Invalid queue record '+id)
    return item
  },
  save(store,item,create) {
    directory(join(store.dir,'queue'),true)
    publish(record(store,item.id),item,create)
    return item
  },
}
const providers = {sqlite,files}
export function readTickets(store) {
  if (store.provider === 'sqlite' && !store.id) return []
  const items = providers[store.provider].list(store)
  for (const item of items) validId(item.id)
  return items.sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id))
}
export function getTicket(store,id) {
  validId(id)
  if (store.provider === 'sqlite' && !store.id) throw Object.assign(Error('Unknown ticket'),{code:'ENOENT'})
  return providers[store.provider].get(store,id)
}
export const readEvents = (store,id) => providers[store.provider].events(store,validId(id))
// The legacy file backend keeps one JSONL log per attempt. Only SQLite
// can read multiple attempts through a single read-only transaction.
export function readAttemptEvents(store, tickets) {
  if (store.provider !== 'sqlite') return
  for (const ticket of tickets) validId(ticket.id)
  return sqlite.attemptEvents(store, tickets)
}
export function saveTicket(store,item,create=false,event) {
  validId(item.id)
  return withWriter(store,()=>providers[store.provider].save(store,item,create,event))
}

function canonical(dir) {
  if (stat(dir)) return fs.realpathSync(dir)
  return join(canonical(dirname(dir)),basename(dir))
}
function storageHome(fallback) {
  const path = process.env.FACTORY_HOME ?? fallback ?? join(homedir(),'.factory')
  if (typeof path !== 'string' || !(isAbsolute(path) || path.startsWith('~/'))) throw Error('Storage home must be an absolute path')
  return canonical(path.startsWith('~/') ? join(homedir(),path.slice(2)) : path)
}
function locate(root) {
  const checkout = fs.realpathSync(root)
  const dot = join(checkout,'.git')
  const entry = stat(dot)
  let common, primary = checkout
  if (entry?.isDirectory()) common = dot
  else if (entry?.isFile()) {
    const path = execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],
      {cwd:checkout,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
    common = fs.realpathSync(path)
    if (basename(common) === '.git') primary = dirname(common)
  } else if (entry) throw Error('Unsafe Git directory')
  const pointer = common && join(common,'factory-storage.json')
  const exists = pointer && stat(pointer)
  const existing = exists && read(pointer)
  if (exists && (!existing || !uuid.test(existing.id) || typeof existing.home !== 'string' || !isAbsolute(existing.home))) throw Error('Invalid storage pointer')
  const config = join(primary,'.factory')
  const local = join(config,'local.json')
  const options = directory(config) && stat(local) ? read(local).storage : undefined
  if (options?.provider && options.provider !== 'sqlite') throw Error('Unsupported storage provider')
  const home = storageHome(options?.path ?? existing?.home)
  for (const base of common ? [primary,checkout,common] : []) {
    for (const target of [home,join(home,'projects'),join(home,'backups')]) {
      if (target === base || target.startsWith(base+sep)) throw Error('Storage must be outside the checkout')
    }
  }
  if (!common && (home === join(primary,'.factory','state') || home.startsWith(join(primary,'.factory','state')+sep))) throw Error('Storage must be outside the state directory')
  if (existing && existing.home !== home) throw Error('Storage home differs from the registered location. Use the original home.')
  return {root:checkout,common,primary,pointer,existing,home,name:basename(primary)}
}
function registered(base,id) {
  const dir = join(base.home,'projects',id)
  if (!uuid.test(id) || !directory(dirname(dir)) || !directory(dir) || !stat(join(dir,'state.db'))) throw Error('Registered project unavailable')
  const info = read(join(dir,'project.json'))
  if (info.schema !== 1 || info.id !== id || typeof info.name !== 'string') throw Error('Invalid storage registration')
  return {...base,provider:'sqlite',dir,id,name:info.name}
}

// A single shared maintenance lease covers every linked worktree, even on first use.
export function maintenance(base,fn) {
  if (!base.common) throw Error('Storage administration requires a Git repository')
  const lock = join(base.common,'factory-admin.lock')
  const key = process.pid+'-'+randomUUID()
  try { fs.symlinkSync(key,lock) } catch (e) {
    if (e.code !== 'EEXIST') throw e
    const busy = Object.assign(Error('Storage maintenance in progress'),{code:'ESTORAGEBUSY'})
    let owner
    try { owner = fs.readlinkSync(lock) } catch (err) {
      if (err.code === 'ENOENT') throw busy
      throw err
    }
    let recovered = false
    if (/^\d+-/.test(owner)) {
      try { process.kill(Number(owner.split('-')[0]),0) } catch (err) {
        if (err.code === 'ESRCH') {
          const reclaim = lock+'.'+basename(owner)
          fs.symlinkSync(key,reclaim)
          try {
            if (fs.readlinkSync(lock) !== owner) throw Error('Concurrent storage operation')
            fs.unlinkSync(lock)
            fs.symlinkSync(key,lock)
            recovered = true
          } finally { fs.unlinkSync(reclaim) }
        }
      }
    }
    if (!recovered) throw busy
  }
  try { return fn() } finally { fs.unlinkSync(lock) }
}

export function register(base,prepare) {
  if (stat(base.pointer)) return storage(base.root)
  const parent = join(base.home,'projects')
  directory(parent,true)
  const id = randomUUID(), final = join(parent,id)
  const dir = fs.mkdtempSync(join(parent,'.stage-'))
  const next = {...base,id,dir,provider:'sqlite'}
  try {
    sqlite.init(next)
    if (prepare) prepare(next)
    publish(join(dir,'project.json'),{schema:1,id,name:base.name},false)
    fs.renameSync(dir,final)
    try { publish(base.pointer,{id,home:base.home},false) }
    catch (e) { fs.renameSync(final,dir); throw e }
    return {...next,dir:final}
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
}

// Discover legacy queues before publishing a repository-wide identity. Ask Git
// for paths, never infer them from a branch name or a worker-supplied registry.
function legacyRoots(base) {
  const {common,primary,home} = base
  if (!common || !directory(join(common,'worktrees'))) return [primary]
  const entries = execFileSync('git',['worktree','list','--porcelain','-z'],
    {cwd:base.root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).split('\0')
  const roots = new Set([primary])
  for (const entry of entries) {
    if (!entry.startsWith('worktree ')) continue
    const path = entry.slice(9)
    if (!stat(path)) continue
    const root = fs.realpathSync(path)
    if ([home,join(home,'projects'),join(home,'backups')].some(p=>p === root || p.startsWith(root+sep)))
      throw Error('Storage must be outside the checkout')
    if (directory(join(root,'.factory')) && directory(join(root,'.factory','state'))) roots.add(root)
  }
  return [...roots]
}

export function storage(root,{create=false,inspect=false}={}) {
  const base = locate(root)
  const {primary,common,existing,home} = base
  if (existing) return registered(base,existing.id)
  const roots = legacyRoots(base)
  if (roots.length > 1 && !inspect) throw Error('Linked worktree has legacy state. Inspect factory storage status before migration.')
  const dir = join(primary,'.factory','state')
  if (roots.length > 1) {
    const sources = roots.map(path=>join(path,'.factory','state')).filter(path=>directory(path))
    return {...base,dir:sources[0],provider:'files',id:null,sources}
  }
  if (!common || directory(dir)) {
    if (create) {
      directory(dirname(dir),true)
      directory(dir,true)
    }
    return {...base,dir,provider:'files',id:null}
  }
  if (!create) return {...base,id:null,dir:join(home,'projects','.unregistered'),provider:'sqlite'}
  return exclusive(base,()=>register(base))
}

// Only hold this lease to publish a record or acquire a long-lived coordinator
// lock. Never wait on a worker or the network while holding it.
export function withWriter(store,fn) {
  if (!store.common) return fn()
  return exclusive(store,()=>{
    if (store.provider === 'files' && stat(store.pointer)) throw Error('Storage migrated. Reopen the project.')
    if (store.provider === 'sqlite' && (!store.id || read(store.pointer).id !== store.id)) throw Error('Storage unavailable')
    return fn()
  })
}

function exclusive(base,fn) {
  for (let retry=0;;retry++) {
    try { return maintenance(base,fn) }
    catch (e) {
      if (e.code !== 'ESTORAGEBUSY' || retry >= 250) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20)
    }
  }
}

export function projects(root) {
  // A global board must not consult the launch directory's Git metadata or local config.
  const home = root === undefined ? storageHome() : locate(root).home
  const parent = join(home,'projects')
  if (!directory(parent)) return []
  return fs.readdirSync(parent,{withFileTypes:true}).filter(d=>d.isDirectory() && uuid.test(d.name))
    .map(d=>registered({home},d.name)).sort((a,b)=>a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}
