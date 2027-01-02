#!/usr/bin/env node
import { configCommand } from '../src/cli/config.mjs'
import pkg from '../package.json' with { type: 'json' }
import { checkDocs, context } from '../src/cli/docs.mjs'
import { diagnose, format } from '../src/cli/diagnostics.mjs'
import { help } from '../src/cli/help.mjs'
import { manageProfile } from '../src/cli/profile.mjs'
import { codeOf, ensure, failure } from '../src/core/errors.mjs'

const helpFlags = ['-h', '--help']
const args = process.argv.slice(2)
const leadingJson = args[0] === '--json'
const json = leadingJson || args.at(-1) === '--json'
if (leadingJson) args.shift()
else if (json) args.pop()
async function main([name, value, flag]) {
  if (!json) {
    if (args.length === 0) return help()
    if (args.length === 1 && ['--version', '-v'].includes(name)) return pkg.version
    if (helpFlags.includes(name)) return help(args.slice(1))
    if (helpFlags.includes(args.at(-1))) return help(args.slice(0, -1))
    if (name === 'help') return help(args.slice(1))
  }
  if (name === 'config') return configCommand(args.slice(1))
  if (['install', 'uninstall'].includes(name)) {
    ensure(value === 'dsh' && (args.length === 2 || (args.length === 3 && flag === '--dry-run')))
    return manageProfile(name, Boolean(flag))
  }
  if (name === 'docs' && args.length === 2 && value === 'check') return checkDocs()
  if (name === 'context' && args.length === 1) return context()
  if (name === 'history' && args.length === 2) {
    ensure(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value))
    return diagnose(name, value)
  }
  ensure(args.length === 1 && ['doctor', 'status', 'history', 'metrics'].includes(name))
  return diagnose(name)
}

const result = await main(args).catch(e => failure(codeOf(e)))
if (typeof result === 'string') console.log(result)
else {
  const output = json ? JSON.stringify(result) : format(result)
  if (result.ok || json) console.log(output)
  else {
    console.error(output)
    if (result.code === 'INVALID_INPUT') console.error('运行 factory help 查看用法。')
  }
  if (!result.ok) process.exitCode = 1
}
