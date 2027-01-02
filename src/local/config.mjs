import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { validateConfig } from '../core/models.mjs'
import { ensure, FactoryError } from '../core/errors.mjs'

const globalPath = () => join(homedir(), '.software-factory', 'config.json')

export function readConfig(file) {
  const path = file ?? globalPath()
  let fd
  try {
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) return { version: 1, roles: {} }
    ensure(info.isFile() && info.nlink === 1 && info.size <= 16384, 'CONFIG_INVALID')
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const current = fstatSync(fd)
    ensure(current.isFile() && current.size <= 16384, 'CONFIG_INVALID')
    return validateConfig(JSON.parse(readFileSync(fd, 'utf8')), file !== undefined)
  } catch {
    throw new FactoryError('CONFIG_INVALID')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// Serialize read-modify-write across CLI and Web processes. Rename in the
// same directory so a running batch always sees a complete document.
export function updateConfig(change, file) {
  const path = file ?? globalPath()
  const temp = path + '.lock'
  let published = false
  let fd
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    ensure(lstatSync(dirname(path)).isDirectory(), 'CONFIG_INVALID')
    fd = openSync(temp, 'wx', 0o600)
    const next = validateConfig(change(readConfig(file)), file !== undefined)
    writeFileSync(fd, JSON.stringify(next, null, 2) + '\n')
    renameSync(temp, path)
    published = true
    return next
  } catch (error) {
    if (error instanceof FactoryError) throw error
    throw new FactoryError(error.code === 'EEXIST' ? 'CONFIG_BUSY' : 'CONFIG_INVALID')
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
      if (!published) unlinkSync(temp)
    }
  }
}
