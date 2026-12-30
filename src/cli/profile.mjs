import { spawnSync } from 'node:child_process'
import {
  accessSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { BUNDLE, DSH_VERSION, PRESET } from '../contract.mjs'
import { ensure, FactoryError } from '../core/errors.mjs'

const directory = realpathSync(fileURLToPath(new URL('../dsh/', import.meta.url)))
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const defaults = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const safe = condition => ensure(condition, 'PROFILE_CONFLICT')

function dshHome() {
  const configured = process.env.DSH_HOME
  const path = configured?.trim() ? configured : join(homedir(), '.dsh')
  return resolve(/^~(?:[\\/]|$)/.test(path) ? join(homedir(), path.slice(2)) : path)
}

function executable(name, code) {
  for (const folder of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const bin = resolve(folder, name)
    try {
      accessSync(bin, constants.X_OK)
      if (statSync(bin).isFile()) return realpathSync(bin)
    } catch { continue }
  }
  throw new FactoryError(code)
}

// DSH spawns pnpm directly. A shell may silently run a launcher without a
// shebang, and invoking a package-manager shim even for --version can download it.
function directLauncher(path) {
  try {
    const header = Buffer.alloc(256)
    const fd = openSync(path, 'r')
    try { readSync(fd, header) } finally { closeSync(fd) }
    const interpreter = /^#![ \t]*(\/[^\s\0]+)/.exec(header.toString('utf8'))?.[1]
    if (interpreter) {
      accessSync(interpreter, constants.X_OK)
      return statSync(interpreter).isFile()
    }
    const magic = header.readUInt32BE()
    if (process.platform === 'linux') return magic === 0x7f454c46 // ELF
    // 64-bit Mach-O and universal binaries on macOS.
    return process.platform === 'darwin' && [0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(magic)
  } catch { return false }
}

// Never expose DSH output in diagnostics. In particular the rendered config
// can contain private settings supplied by the operator.
function dsh(binary, args, home, code) {
  const result = spawnSync(binary, args, {
    cwd: tmpdir(), env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024
  })
  ensure(result.status === 0 && !result.error, code)
  if (args.includes('--dump-config')) safe(!result.stderr.includes('skipping profile bundle'))
  return result.stdout.trimEnd()
}

const web = home => join(home, 'profiles', 'web')

// One bundle entry, one dependency and the native symlink must agree. Never
// let the package manager take over a different checkout or partial install.
function registration(home) {
  const profile = web(home), modules = join(profile, 'node_modules')
  const file = join(profile, 'package.json'), link = join(modules, BUNDLE)
  for (const path of [dirname(profile), profile, modules, dirname(link)]) {
    const info = stat(path)
    safe(!info || info.isDirectory())
  }
  const info = stat(file)
  safe(!info || (info.isFile() && info.nlink === 1))
  const pkg = info ? JSON.parse(readFileSync(file, 'utf8')) : {}
  safe(pkg && !Array.isArray(pkg) && typeof pkg === 'object')
  const bundles = info ? pkg.dsh?.profile?.bundles : defaults
  safe(Array.isArray(bundles) && bundles.every(b => typeof b === 'string'))
  for (const name of ['devDependencies', 'optionalDependencies', 'peerDependencies']) {
    safe(!Object.hasOwn(pkg[name] ?? {}, BUNDLE))
  }
  const dep = pkg.dependencies?.[BUNDLE]
  const count = bundles.filter(b => b === BUNDLE).length
  const installed = Boolean(count || stat(link) || dep !== undefined)
  if (installed) {
    safe(count === 1 && stat(link)?.isSymbolicLink() && realpathSync(link) === directory &&
      typeof dep === 'string' && dep.startsWith('link:') && realpathSync(resolve(profile, dep.slice(5))) === directory)
  }
  return { installed, bundles }
}

// --dump-config rewrites generated files. Compose only in throwaway profiles.
// Project inputs into a private directory so neither dry-run nor doctor
// modifies the actual profile. DSH itself handles YAML and patch semantics.
function dump(binary, temp, bundles, home) {
  const target = web(temp)
  const link = join(target, 'node_modules', BUNDLE)
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(directory, link, 'dir')
  writeFileSync(join(target, 'package.json'), JSON.stringify({ dsh: { profile: { bundles } } }))
  const dependencies = join(web(home), 'node_modules')
  if (stat(dependencies)) symlinkSync(dependencies, join(temp, 'node_modules'), 'dir')
  for (const [from, to] of [[home, temp], [web(home), target]]) {
    const patch = join(from, 'cordis.patch.yml')
    if (stat(patch)) {
      safe(stat(patch).isFile())
      copyFileSync(patch, join(to, 'cordis.patch.yml'))
    }
  }
  return dsh(binary, ['web', '--dump-config'], temp, 'PROFILE_CONFLICT')
}

// DSH resolves bundle manifests from its installation first, even when a
// profile link exists. Its npm executable is lib/bin.js under that package.
function hostParser(binary) {
  const host = createRequire(resolve(dirname(binary), '../package.json'))
  for (const modules of host.resolve.paths(BUNDLE)) {
    const candidate = join(modules, BUNDLE)
    if (!existsSync(join(candidate, 'package.json'))) continue
    safe(realpathSync(candidate) === directory)
    break
  }
  let parse
  try { parse = host('@deepseek-ai/cordis-plugin-include').parseEntryYaml }
  catch { throw new FactoryError('DSH_VERSION') }
  ensure(typeof parse === 'function', 'DSH_VERSION')
  return parse
}

function checkOtherRow(row) {
  if (!row || typeof row !== 'object') return
  const { id, name, config } = row
  safe(id !== 'preset-' + PRESET)
  if (name === '@deepseek-ai/dsh-agent-preset') {
    const key = config?.id, label = config?.name ?? key
    safe(typeof key === 'string' && typeof label === 'string')
    safe(key !== PRESET && !key.startsWith(PRESET + '.') && label !== 'Factory')
  }
  const group = row.group || name === 'cordis:group' || name === '@deepseek-ai/cordis-plugin-group'
  const children = group ? config : config?.plugins
  if (Array.isArray(children)) children.forEach(checkOtherRow)
}

// The pinned host labels each run of rows with its origin and any overrides.
// Parse each run in the host's YAML dialect, which keeps !!js as inert data.
function checkPreset(text, parse) {
  const [patch] = parse(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'))
  let found = false
  for (const section of text.split(/^(?=# == )/m)) {
    const rows = parse(section)
    safe(Array.isArray(rows))
    if (section.startsWith('# == ' + BUNDLE + '\n')) {
      safe(!found && isDeepStrictEqual(rows, patch.insert))
      found = true
    } else rows.forEach(checkOtherRow)
  }
  safe(found)
}

function inspect(binary, home, action) {
  const temp = mkdtempSync(join(tmpdir(), 'factory-profile-'))
  try {
    const version = dsh(binary, ['--version'], temp, 'DSH_VERSION')
    ensure(version === DSH_VERSION, 'DSH_VERSION')
    const { installed, bundles } = registration(home)
    if (action !== 'uninstall') {
      const candidate = installed ? bundles : [...bundles, BUNDLE]
      const required = [...defaults, BUNDLE]
      safe(isDeepStrictEqual(candidate.filter(name => required.includes(name)), required))
      const parse = hostParser(binary)
      checkPreset(dump(binary, temp, candidate, home), parse)
    }
    return { installed, version, preset: PRESET, profile: 'web' }
  } catch (e) {
    if (e instanceof FactoryError) throw e
    throw new FactoryError('PROFILE_CONFLICT')
  } finally { rmSync(temp, { recursive: true, force: true }) }
}

export function manageProfile(action, dryRun = false) {
  ensure(['install', 'uninstall', 'doctor'].includes(action))
  const home = dshHome(), binary = executable('dsh', 'DSH_VERSION')
  const state = inspect(binary, home, action)
  // Doctor checks the installation prerequisites only for an uninstalled profile.
  const needed = action === 'uninstall' ? state.installed : !state.installed
  if (needed) ensure(directLauncher(executable('pnpm', 'PNPM_MISSING')), 'PNPM_MISSING')
  if (action === 'doctor') return state
  if (needed && !dryRun) {
    const install = action === 'install'
    const args = install ? ['add', 'link:' + directory] : ['remove', BUNDLE]
    dsh(binary, ['plugin', '--profile', 'web', ...args], home, 'INSTALL_FAILED')
    const after = inspect(binary, home, action)
    ensure(after.installed === install, 'INSTALL_FAILED')
    return { ok: true, ...after, action, dryRun, changed: true }
  }
  return { ok: true, ...state, action, dryRun, changed: false, wouldChange: needed }
}
