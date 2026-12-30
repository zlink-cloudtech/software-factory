import {randomUUID} from 'node:crypto'
import {lstatSync,readlinkSync,renameSync,symlinkSync,unlinkSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {withSQLiteMutex} from './adapters/sqlite.mjs'

function readOwner(file) {
  try { return readlinkSync(file) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

function ownerIsLive(file,owner) {
  const pid = Number(/^([1-9]\d*)-[a-z0-9-]+$/i.exec(owner)?.[1])
  if (!Number.isInteger(pid) || pid > 2_147_483_647) throw Error('Invalid lock ' + file)
  try { process.kill(pid,0) }
  catch (error) {
    if (error.code === 'ESRCH') return false
    if (error.code !== 'EPERM') throw error
  }
  return true
}

function publish(file,token) {
  try { symlinkSync(token,file) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    return false
  }
  return true
}

function release(file,token) {
  if (readOwner(file) === token) unlinkSync(file)
}

// All contenders for a lock must use the same mutex directory. The writer
// lock serializes recovery only and is released on process exit.
export function acquireProcessLock(file,{mutexDir,busy,reclaimSuffix='.reclaim-'}) {
  const token = process.pid+'-'+randomUUID()
  if (!publish(file,token)) {
    const owner = readOwner(file)
    if (owner !== undefined && ownerIsLive(file,owner)) throw busy
    withSQLiteMutex(join(mutexDir,'factory-lock-recovery.db'),busy,()=>{
      const current = readOwner(file)
      if (current === undefined) {
        if (!publish(file,token)) throw busy
        return
      }
      if (ownerIsLive(file,current)) throw busy
      // Keep the original reclaim path so an older process also respects it.
      const reclaim = file+reclaimSuffix+current
      const reclaimer = readOwner(reclaim)
      if (reclaimer !== undefined) {
        if (ownerIsLive(reclaim,reclaimer)) throw busy
        unlinkSync(reclaim)
      }
      if (!publish(reclaim,token)) throw busy
      try {
        if (readOwner(file) !== current) throw busy
        renameSync(reclaim,file)
      } catch (error) {
        release(reclaim,token)
        throw error
      }
    })
  }
  return () => release(file,token)
}

// Storage maintenance already excludes coordinator acquisition. The old
// protocol could die after unlinking the primary but before replacing it.
export function clearOrphanedReclaim(file) {
  const primary = /^(.+\.lock)\.reclaim-[1-9]\d*-[a-z0-9-]+$/i.exec(basename(file))?.[1]
  if (!primary || lstatSync(join(dirname(file),primary),{throwIfNoEntry:false})) return false
  const reclaimer = readOwner(file)
  if (reclaimer === undefined) return true
  if (ownerIsLive(file,reclaimer)) return false
  unlinkSync(file)
  return true
}
