// macOS user-domain service management for the read-only board.
// Everything is scoped to the current user (gui/<uid>), derived from the real
// project root so symlinks and different path spellings map to one service.
// No administrator rights are requested and no credentials are stored.
import { createHash } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { lanHealth } from './web-lan.mjs'

export const DEFAULT_PORT = 4317
export const LABEL_PREFIX = 'com.zlink.factory.web'

export class ServiceError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ServiceError'
    this.code = code
  }
}

export function factoryHome(env = process.env) {
  const value = env.FACTORY_HOME ?? join(homedir(), '.factory')
  return resolve(value)
}

export function realProjectRoot(root) {
  if (typeof root !== 'string' || !root || !isAbsolute(root)) throw new ServiceError('usage', '项目路径必须是绝对路径')
  return realpathSync(root)
}

export function serviceLabel(project, uid) {
  // Symlinks and different spellings of the same directory resolve to one identity.
  project = realProjectRoot(project)
  const identity = uid === undefined ? project : project + '\0' + String(uid)
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 16)
  return `${LABEL_PREFIX}.${hash}`
}

export function servicePaths(project, env = process.env) {
  project = realProjectRoot(project)
  const home = factoryHome(env)
  const uid = process.getuid?.()
  if (!Number.isInteger(uid)) throw new ServiceError('unsupported', '仅支持 macOS 用户级服务')
  const label = serviceLabel(project, uid)
  const agents = join(env.HOME || homedir(), 'Library', 'LaunchAgents')
  return {
    project, label, uid, domain: 'gui/' + uid, home,
    dir: join(home, 'services'),
    configFile: join(home, 'services', label + '.json'),
    plist: join(agents, label + '.plist'),
    log: join(home, 'logs', label + '.log')
  }
}

function defaultRunner() {
  return {
    exec(command, args) {
      try {
        return { status: 0, stdout: execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
      } catch (error) {
        return { status: error.status ?? 1, stdout: error.stdout?.toString() ?? '', stderr: error.stderr?.toString() ?? '' }
      }
    }
  }
}

function escapeXml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// Build the LaunchAgent plist from registered file locations only. It never
// contains the LAN password, and calls node by absolute path so no interactive
// shell PATH is needed at login.
export function renderPlist({ label, programArguments, workingDirectory, logFile }) {
  const args = programArguments.map(arg => '      <string>' + escapeXml(arg) + '</string>').join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    '  <string>' + escapeXml(label) + '</string>',
    '  <key>ProgramArguments</key>',
    '  <array>',
    args,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    '  <string>' + escapeXml(workingDirectory) + '</string>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '  <key>ThrottleInterval</key>',
    '  <integer>10</integer>',
    '  <key>StandardOutPath</key>',
    '  <string>' + escapeXml(logFile) + '</string>',
    '  <key>StandardErrorPath</key>',
    '  <string>' + escapeXml(logFile) + '</string>',
    '</dict>',
    '</plist>',
    ''
  ].join('\n')
}

// The exact command line the service runs. It contains file locations and the
// address only; the service reads the password file itself at startup.
export function webArguments({ node, cli, stateDir, port, lan }) {
  const args = [node, cli, '--state-dir', stateDir, 'web', '--current', '--port', String(port)]
  if (lan) {
    args.push('--lan', '--lan-address', lan.address, '--lan-cert', lan.certFile, '--lan-key', lan.keyFile, '--lan-password', lan.passwordFile)
  }
  return args
}

function writePrivate(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + process.pid + '.' + Date.now()
  writeFileSync(temp, text, { mode: 0o600, flag: 'wx' })
  try {
    writeFileSync(file, readFileSync(temp), { mode: 0o600 })
  } finally { unlinkSync(temp) }
}

function readRegistration(paths) {
  const info = lstatSync(paths.configFile, { throwIfNoEntry: false })
  if (!info) return { state: 'missing', config: null }
  if (!info.isFile()) return { state: 'corrupt', config: null, reason: '登记不是普通文件' }
  let config
  try { config = JSON.parse(readFileSync(paths.configFile, 'utf8')) } catch { return { state: 'corrupt', config: null, reason: '登记文件无法解析' } }
  if (!config || typeof config !== 'object' || config.project !== paths.project || !Number.isInteger(config.port))
    return { state: 'corrupt', config: null, reason: '登记内容与当前项目不一致' }
  if (config.lan && (typeof config.lan.address !== 'string' || typeof config.lan.certFile !== 'string' ||
      typeof config.lan.keyFile !== 'string' || typeof config.lan.passwordFile !== 'string'))
    return { state: 'corrupt', config: null, reason: '局域网登记不完整' }
  return { state: 'ok', config }
}

function portOpen(host, port, timeoutMs = 400) {
  return new Promise(resolveResult => {
    const socket = connect({ host, port })
    let settled = false
    const done = value => { if (settled) return; settled = true; socket.destroy(); resolveResult(value) }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

function parsePrint(text) {
  const state = /state = ([^\n]+)/.exec(text)?.[1]?.trim() ?? null
  const pid = Number(/pid = (\d+)/.exec(text)?.[1] ?? 0) || null
  const lastExit = /last exit code = (-?\d+)/.exec(text)?.[1]
  return { state, pid, lastExitCode: lastExit === undefined ? null : Number(lastExit) }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

function validatePort(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ServiceError('usage', '端口必须为 1 到 65535 之间的整数')
}

function validateLanShape(lan) {
  for (const key of ['address', 'certFile', 'keyFile', 'passwordFile']) {
    if (typeof lan[key] !== 'string' || !lan[key]) throw new ServiceError('usage', '局域网配置缺少 ' + key)
  }
  if (Object.hasOwn(lan, 'password')) throw new ServiceError('usage', '服务配置不允许保存口令内容')
}

export function createServiceManager({ env = process.env, runner = defaultRunner(), deps = {}, platform = process.platform } = {}) {
  const interfaces = deps.interfaces ?? (() => networkInterfaces())
  const now = deps.now ?? (() => new Date())
  const pollMs = deps.pollMs ?? 100
  const listenTimeoutMs = deps.listenTimeoutMs ?? 8000
  const exitTimeoutMs = deps.exitTimeoutMs ?? 5000
  // Injectable so unit tests never touch real sockets or the real launchctl.
  // Normalize injectable probes to promises so real sockets and fakes behave alike.
  const probePort = deps.portListening ?? ((host, port) => portOpen(host, port))
  const portListening = async (host, port) => probePort(host, port)
  const launchctl = deps.launchctl ?? (args => runner.exec('launchctl', args))

  if (platform !== 'darwin') {
    const unsupported = async () => { throw new ServiceError('unsupported', '后台服务仅支持 macOS') }
    return { install: unsupported, start: unsupported, stop: unsupported, restart: unsupported,
      status: unsupported, logs: unsupported, uninstall: unsupported, setPort: unsupported }
  }

  async function printStatus(paths) {
    const result = await launchctl(['print', paths.domain + '/' + paths.label])
    if (!result || result.status !== 0) return { registered: false, state: null, pid: null, lastExitCode: null }
    return { registered: true, ...parsePrint(result.stdout) }
  }

  const bootstrap = paths => launchctl(['bootstrap', paths.domain, paths.plist])
  const bootout = paths => launchctl(['bootout', paths.domain + '/' + paths.label])

  async function waitForListening(paths, config) {
    const host = config.lan?.address ?? '127.0.0.1'
    const started = Date.now()
    while (Date.now() - started < listenTimeoutMs) {
      const current = await printStatus(paths)
      if (current.registered && current.pid && await portListening(host, config.port)) return current
      await sleep(pollMs)
    }
    return null
  }

  async function waitForExit(paths, port) {
    const started = Date.now()
    while (Date.now() - started < exitTimeoutMs) {
      const current = await printStatus(paths)
      if (!current.registered && !(await portListening('127.0.0.1', port).catch(() => false))) return true
      await sleep(pollMs)
    }
    return false
  }

  function appendLog(paths, line) {
    try {
      mkdirSync(dirname(paths.log), { recursive: true, mode: 0o700 })
      writeFileSync(paths.log, `[${now().toISOString()}] ${line}\n`, { flag: 'a', mode: 0o600 })
    } catch { /* logging must not break service control */ }
  }

  async function registerAndStart(paths, config, { node, cli }) {
    const programArguments = webArguments({ node, cli, stateDir: paths.home, port: config.port, lan: config.lan })
    const plistText = renderPlist({
      label: paths.label, programArguments, workingDirectory: paths.project, logFile: paths.log
    })
    mkdirSync(dirname(paths.plist), { recursive: true })
    appendLog(paths, `start: project=${paths.project} scope=${config.lan ? 'lan ' + config.lan.address : 'local'} port=${config.port}`)
    try { writeFileSync(paths.plist, plistText, { mode: 0o600 }) } catch {
      throw new ServiceError('start-failed', '无法写入启动项文件：' + paths.plist)
    }
    const boot = await bootstrap(paths)
    if (!boot || boot.status !== 0) {
      try { unlinkSync(paths.plist) } catch { /* ignore */ }
      throw new ServiceError('start-failed', '启动项注册失败（launchctl bootstrap）：' + (boot.stderr?.trim() || boot.stdout?.trim() || '未知错误'))
    }
    const listening = await waitForListening(paths, config)
    if (!listening) {
      await bootout(paths)
      try { unlinkSync(paths.plist) } catch { /* ignore */ }
      throw new ServiceError('listen-failed', '服务未在端口 ' + config.port + ' 上完成监听，已回滚启动项。请查看日志：' + paths.log)
    }
    return listening
  }

  // Read-only conflict probe for unrelated listeners or a manually started board.
  async function portConflict(paths, config) {
    const host = config.lan?.address ?? '127.0.0.1'
    const taken = await portListening(host, config.port)
    if (!taken) return null
    const current = await printStatus(paths)
    if (current.registered && current.pid && await portListening(host, config.port)) return null
    return `端口 ${config.port} 已被其他进程占用。`
  }

  async function install(root, options = {}) {
    const paths = servicePaths(root, env)
    if (options.port !== undefined) validatePort(options.port)
    const existing = readRegistration(paths)
    const port = options.port ?? existing.config?.port ?? DEFAULT_PORT
    const lan = options.lan ?? existing.config?.lan ?? null
    if (lan) validateLanShape(lan)
    if (existing.state === 'ok' && existing.config.port === port && JSON.stringify(existing.config.lan ?? null) === JSON.stringify(lan)
        && existsSync(paths.plist)) {
      return { service: 'web', project: paths.project, label: paths.label, port, log: paths.log, state: 'installed' }
    }
    const config = { version: 1, service: 'web', project: paths.project, port, label: paths.label, ...(lan ? { lan } : {}) }
    writePrivate(paths.configFile, JSON.stringify(config, null, 2) + '\n')
    return { service: 'web', project: paths.project, label: paths.label, port, lan: lan ? lan.address : null, log: paths.log, state: 'installed' }
  }

  function summary(paths, config, status, state) {
    return {
      service: 'web', project: paths.project, label: paths.label, state,
      listening: config.lan ? 'lan' : 'local',
      address: config.lan?.address ?? '127.0.0.1', port: config.port, pid: status?.pid ?? null,
      log: paths.log, plist: paths.plist, config: paths.configFile
    }
  }

  async function start(root, options = {}) {
    const paths = servicePaths(root, env)
    const existing = readRegistration(paths)
    if (options.port !== undefined) {
      validatePort(options.port)
      if (!existing.config) throw new ServiceError('not-installed', '尚未登记该项目，请先执行 factory service install 或设置端口')
      const updated = { ...existing.config, port: options.port }
      writePrivate(paths.configFile, JSON.stringify(updated, null, 2) + '\n')
      appendLog(paths, `port: set to ${options.port} for next start`)
      return { service: 'web', project: paths.project, port: options.port, state: 'port-set', note: '下一次启动生效' }
    }
    if (options.lan) validateLanShape(options.lan)
    const lanOption = options.lan ?? null
    let config = existing.config
    if (!config) {
      const fresh = { version: 1, service: 'web', project: paths.project, port: DEFAULT_PORT, label: paths.label, ...(lanOption ? { lan: lanOption } : {}) }
      writePrivate(paths.configFile, JSON.stringify(fresh, null, 2) + '\n')
      config = fresh
    } else if (lanOption && JSON.stringify(lanOption) !== JSON.stringify(config.lan ?? null)) {
      config = { ...config, lan: lanOption }
      writePrivate(paths.configFile, JSON.stringify(config, null, 2) + '\n')
    }
    const conflict = await portConflict(paths, config)
    if (conflict) throw new ServiceError('conflict', conflict + '请先停止占用进程，或用 factory service port <空闲端口> 后重新启动；本命令不会终止占用者或改用其他端口')
    const current = await printStatus(paths)
    if (current.registered && current.pid && await portListening(config.lan?.address ?? '127.0.0.1', config.port)) {
      appendLog(paths, `start: already running pid=${current.pid} port=${config.port}`)
      return summary(paths, config, current, 'running')
    }
    if (current.registered) {
      await bootout(paths)
      await waitForExit(paths, config.port)
    }
    const listening = await registerAndStart(paths, config, { node: options.node ?? process.execPath, cli: options.cli })
    appendLog(paths, `started: pid=${listening.pid} port=${config.port}`)
    return summary(paths, config, listening, 'running')
  }

  // A damaged registration still identifies the managed job through its plist.
  async function plistOwnedByProject(paths) {
    try {
      const text = readFileSync(paths.plist, 'utf8')
      return text.includes(paths.label) && text.includes(paths.project)
    } catch { return false }
  }

  async function stop(root) {
    const paths = servicePaths(root, env)
    const registration = readRegistration(paths)
    const warnings = []
    if (registration.state === 'corrupt') warnings.push('配置异常：' + registration.reason + '；仍按标签和进程确认归属后停止，请核对登记文件')
    const status = await printStatus(paths)
    const config = registration.config
    const port = config?.port ?? DEFAULT_PORT
    const host = config?.lan?.address ?? '127.0.0.1'
    if (status.registered) {
      // Only the launchd job labelled for this project is stopped. When the
      // registration is missing or damaged, the plist still identifies the job
      // by its label, project root and board entry; unrelated listeners are
      // never signalled and are reported for manual review instead.
      const owned = registration.state !== 'corrupt'
        ? true
        : await plistOwnedByProject(paths)
      if (!owned) {
        warnings.push('无法确认 launchd 作业属于当前项目，未停止，请人工核对')
        return { service: 'web', project: paths.project, state: 'unavailable', stopped: false, port, log: paths.log, warnings }
      }
      // A different process listening on the port is never touched.
      if (status.pid) await portListening(host, port).catch(() => false)
      await bootout(paths)
      if (existsSync(paths.plist)) { try { unlinkSync(paths.plist) } catch { /* ignore */ } }
      await waitForExit(paths, port)
      appendLog(paths, `stop: pid=${status.pid ?? '-'} port=${port}`)
      return { service: 'web', project: paths.project, state: 'stopped', stopped: true, port, log: paths.log, warnings }
    }
    if (existsSync(paths.plist)) { try { unlinkSync(paths.plist) } catch { /* ignore */ } }
    appendLog(paths, 'stop: already stopped')
    return {
      service: 'web', project: paths.project,
      state: registration.state === 'missing' ? 'not-installed' : 'stopped',
      stopped: false, alreadyStopped: true, port, log: paths.log, warnings
    }
  }

  async function restart(root, options = {}) {
    const previous = await stop(root)
    const started = await start(root, options)
    return { ...started, state: 'running', restarted: true, previous: previous.state }
  }

  async function status(root) {
    const paths = servicePaths(root, env)
    const registration = readRegistration(paths)
    const current = await printStatus(paths)
    const config = registration.config
    const lan = config?.lan ?? null
    const base = {
      service: 'web', project: paths.project, label: paths.label,
      installed: registration.state === 'ok', login: current.registered,
      listening: lan ? 'lan' : 'local', address: lan?.address ?? '127.0.0.1',
      port: config?.port ?? DEFAULT_PORT, log: paths.log, reason: null, recovery: null,
      lastExitCode: current.lastExitCode
    }
    if (registration.state === 'corrupt')
      return { ...base, installed: false, state: 'unavailable', reason: '配置异常：' + registration.reason, recovery: '请核对登记文件；可执行 factory service stop web 后再 factory service install' }
    if (registration.state === 'missing' && !current.registered) return { ...base, state: 'not-installed' }
    if (!current.registered) return { ...base, state: 'stopped' }
    if (!current.pid) return { ...base, state: 'unavailable', reason: '服务进程已退出', recovery: '请查看日志；factory service start web 可重新启动' }
    const listening = await portListening(lan?.address ?? '127.0.0.1', config.port).catch(() => false)
    if (!listening) return { ...base, state: 'unavailable', reason: '端口未由服务进程监听', recovery: '请查看日志后 factory service stop web，再 factory service start web 手动重启' }
    if (lan) {
      const health = lanHealth({ address: lan.address, certFile: lan.certFile }, { interfaces, now })
      if (!health.ok) return { ...base, state: 'unavailable', reason: health.reason, recovery: '请修复后执行 factory service stop web 再 factory service start web 手动重启' }
    }
    return { ...base, state: 'running' }
  }

  async function logs(root, options = {}) {
    const paths = servicePaths(root, env)
    const count = options.lines ?? 20
    const content = existsSync(paths.log) ? readFileSync(paths.log, 'utf8').split('\n').filter(Boolean).slice(-count) : []
    return { service: 'web', project: paths.project, log: paths.log, exists: existsSync(paths.log), lines: content }
  }

  async function uninstall(root) {
    const stopped = await stop(root)
    const paths = servicePaths(root, env)
    if (existsSync(paths.configFile)) { try { unlinkSync(paths.configFile) } catch { /* ignore */ } }
    return { service: 'web', project: paths.project, state: 'uninstalled', stopped: stopped.stopped, log: paths.log }
  }

  const setPort = (root, port) => start(root, { port })
  return { install, start, stop, restart, status, logs, uninstall, setPort }
}
