import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export function dshHome() {
  const configured = process.env.DSH_HOME
  const path = configured?.trim() ? configured : join(homedir(), '.dsh')
  return resolve(/^~(?:[\\/]|$)/.test(path) ? join(homedir(), path.slice(2)) : path)
}

export const localConfigPath = () => join(dshHome(), 'profiles', 'web', 'software-factory.json')
