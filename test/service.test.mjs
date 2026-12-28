import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServiceManager, serviceLabel, servicePaths, webArguments } from '../src/service.mjs'

const password = 'Zq7mN2pX4vR8tK1wB5cD9fG3hJ6lS0aY'

function project(t, name = 'project') {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-service-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home')
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true })
  const root = join(base, name)
  mkdirSync(root)
  const env = { ...process.env, HOME: home, FACTORY_HOME: join(base, 'state') }
  return { base, home, root, env }
}

// A tiny launchd simulator: one registered job, print/bootstrap/bootout.
function fakeLaunchd(envHooks = {}) {
  const calls = []
  const job = { registered: false, pid: 0, listening: true, exitCode: null, port: 0, address: '127.0.0.1' }
  const launchctl = args => {
    calls.push(args)
    if (args[0] === 'print') {
      if (!job.registered) return { status: 113, stdout: '', stderr: 'Could not find service' }
      return { status: 0, stdout: `service = gui/501/${args[1].split('/').pop()}\nstate = running\n\tpid = ${job.pid}\n\tlast exit code = ${job.exitCode ?? 0}\n`, stderr: '' }
    }
    if (args[0] === 'bootstrap') {
      if (job.registered) return { status: 37, stdout: '', stderr: 'service already loaded' }
      const plist = readFileSync(args[2], 'utf8')
      job.registered = true
      job.pid = envHooks.pid ?? 4321
      // The service only listens on the port written in its own plist.
      job.port = Number(/--port<\/string>\s*<string>(\d+)<\/string>/.exec(plist)?.[1] ?? 0)
      job.address = /--lan-address<\/string>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? '127.0.0.1'
      return { status: 0, stdout: '', stderr: '' }
    }
    if (args[0] === 'bootout') {
      job.registered = false
      job.pid = 0
      return { status: 0, stdout: '', stderr: '' }
    }
    return { status: 1, stdout: '', stderr: 'unexpected ' + args.join(' ') }
  }
  return { calls, job, launchctl, runner: { exec: (command, args) => launchctl(args) } }
}

function makeManager(env, fake, extra = {}) {
  return createServiceManager({
    env,
    runner: fake.runner,
    deps: {
      pollMs: 1, listenTimeoutMs: 5, exitTimeoutMs: 5,
      launchctl: fake.launchctl,
      portListening: extra.portListening ?? ((host, port) => fake.job.registered && fake.job.listening && fake.job.port === port && fake.job.address === host),
      interfaces: extra.interfaces ?? (() => ({ en0: [{ address: '192.168.50.10', family: 'IPv4' }] })),
      now: extra.now ?? (() => new Date())
    },
    platform: extra.platform ?? 'darwin'
  })
}

const cli = '/repo/bin/factory.mjs'

test('service labels are stable per real project and isolated between projects', async t => {
  const a = project(t, 'alpha')
  const b = project(t, 'beta')
  const link = join(a.base, 'alpha-link')
  symlinkSync(a.root, link)
  assert.equal(serviceLabel(a.root, 501), serviceLabel(link, 501))
  assert.equal(serviceLabel(a.root, 501), serviceLabel(link + '/', 501))
  assert.notEqual(serviceLabel(a.root, 501), serviceLabel(b.root, 501))
  assert.notEqual(serviceLabel(a.root, 501), serviceLabel(a.root, 502))
  assert.equal(servicePaths(link, a.env).label, servicePaths(a.root, a.env).label)
  assert.equal(servicePaths(a.root, a.env).domain, 'gui/' + process.getuid())
})

test('start registers a LaunchAgent, is idempotent, and sets a fixed port upon request', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  assert.equal((await manager.status(p.root)).state, 'not-installed')
  const started = await manager.start(p.root, { node: '/usr/bin/node', cli })
  assert.equal(started.state, 'running')
  assert.equal(started.port, 4317)
  assert.equal(started.listening, 'local')
  assert.equal(started.log, join(p.env.FACTORY_HOME, 'logs', started.label + '.log'))
  const plist = readFileSync(join(p.home, 'Library', 'LaunchAgents', started.label + '.plist'), 'utf8')
  assert.match(plist, /<key>RunAtLoad<\/key>/)
  assert.match(plist, /<key>KeepAlive<\/key>/)
  assert.match(plist, /<key>SuccessfulExit<\/key>/)
  assert.match(plist, /<string>\/usr\/bin\/node<\/string>/)
  assert.match(plist, /--port<\/string>\s*<string>4317<\/string>/)
  assert.match(plist, /--current/)
  assert.match(plist, /--state-dir/)
  // Only the current user's domain is used and no sudo is requested.
  assert.ok(fake.calls.every(args => !args.includes('sudo')))
  assert.ok(fake.calls.every(args => args[0] === 'print' || args[1].startsWith('gui/' + process.getuid())))
  // A second start with the same configuration is a no-op.
  const bootstraps = fake.calls.filter(a => a[0] === 'bootstrap').length
  const again = await manager.start(p.root, { node: '/usr/bin/node', cli })
  assert.equal(again.state, 'running')
  assert.equal(fake.calls.filter(a => a[0] === 'bootstrap').length, bootstraps)
  // Setting a port applies to the next start.
  const portSet = await manager.setPort(p.root, 4500)
  assert.equal(portSet.port, 4500)
  const registered = JSON.parse(readFileSync(join(p.env.FACTORY_HOME, 'services', started.label + '.json'), 'utf8'))
  assert.equal(registered.port, 4500)
  const restarted = await manager.start(p.root, { node: '/usr/bin/node', cli })
  assert.equal(restarted.port, 4500)
  const plistNow = readFileSync(join(p.home, 'Library', 'LaunchAgents', started.label + '.plist'), 'utf8')
  assert.match(plistNow, /--port<\/string>\s*<string>4500<\/string>/)
})

test('lan registration never stores or passes the password and the plist stays secret-free', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  const files = { pw: join(p.base, 'pw-dir', 'secret.pw') }
  mkdirSync(join(p.base, 'pw-dir'))
  writeFileSync(files.pw, password + '\n', { mode: 0o600 })
  const lan = { address: '192.168.50.10', certFile: '/safe/lan.pem', keyFile: '/safe/lan.key', passwordFile: files.pw }
  const started = await manager.start(p.root, { node: '/usr/bin/node', cli, lan })
  assert.equal(started.listening, 'lan')
  assert.equal(started.address, '192.168.50.10')
  const label = started.label
  for (const file of [join(p.env.FACTORY_HOME, 'services', label + '.json'), join(p.home, 'Library', 'LaunchAgents', label + '.plist'), join(p.env.FACTORY_HOME, 'logs', label + '.log')]) {
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes(password), file)
  }
  const args = webArguments({ node: '/usr/bin/node', cli, stateDir: p.env.FACTORY_HOME, port: 4317, lan })
  assert.ok(!args.join(' ').includes(password))
  assert.ok(args.includes('--lan-password') && args.includes(files.pw))
  assert.equal(statSync(join(p.env.FACTORY_HOME, 'services', label + '.json')).mode & 0o777, 0o600)
})

test('port conflicts fail safely without touching the occupant', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake, { portListening: () => true })
  await assert.rejects(manager.start(p.root, { node: '/usr/bin/node', cli }),
    error => error.code === 'conflict' && /端口 4317 已被其他进程占用/.test(error.message) && /不会终止占用者/.test(error.message))
  assert.equal(fake.job.registered, false)
  assert.equal(existsSync(join(p.home, 'Library', 'LaunchAgents')), true)
  assert.equal(fake.calls.filter(a => a[0] === 'bootstrap').length, 0)
})

test('stop is idempotent, clears the plist and logon item, and keeps user files intact', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  const userFile = join(p.base, 'cert.pem')
  writeFileSync(userFile, 'cert', { mode: 0o600 })
  chmodSync(userFile, 0o640)
  const started = await manager.start(p.root, { node: '/usr/bin/node', cli })
  const plist = join(p.home, 'Library', 'LaunchAgents', started.label + '.plist')
  assert.equal(existsSync(plist), true)
  const first = await manager.stop(p.root)
  assert.equal(first.stopped, true)
  assert.equal(existsSync(plist), false)
  assert.equal(fake.job.registered, false)
  const second = await manager.stop(p.root)
  assert.equal(second.alreadyStopped, true)
  assert.equal(second.stopped, false)
  assert.equal(statSync(userFile).mode & 0o777, 0o640)
  assert.equal(readFileSync(userFile, 'utf8'), 'cert')
  // Log and registration survive a stop.
  assert.equal(existsSync(join(p.env.FACTORY_HOME, 'services', started.label + '.json')), true)
  assert.equal(existsSync(started.log), true)
  assert.match(readFileSync(started.log, 'utf8'), /start: project=/)
})

test('stop still works after the registration is damaged and reports it', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  const started = await manager.start(p.root, { node: '/usr/bin/node', cli })
  const config = join(p.env.FACTORY_HOME, 'services', started.label + '.json')
  writeFileSync(config, '{broken')
  const status = await manager.status(p.root)
  assert.equal(status.state, 'unavailable')
  assert.match(status.reason, /配置异常/)
  const stopped = await manager.stop(p.root)
  assert.equal(stopped.stopped, true)
  assert.ok(stopped.warnings.some(w => /配置异常/.test(w)))
  assert.equal(fake.job.registered, false)
})

test('status distinguishes not-installed, stopped, running and unavailable', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  assert.equal((await manager.status(p.root)).state, 'not-installed')
  await manager.install(p.root)
  assert.equal((await manager.status(p.root)).state, 'stopped')
  const started = await manager.start(p.root, { node: '/usr/bin/node', cli })
  const running = await manager.status(p.root)
  assert.equal(running.state, 'running')
  assert.equal(running.listening, 'local')
  assert.equal(running.port, 4317)
  assert.equal(running.log, started.log)
  await manager.stop(p.root)
  assert.equal((await manager.status(p.root)).state, 'stopped')
})

test('lan status reports expired certificates and missing addresses with manual restart guidance', async t => {
  const p = project(t)
  const certFile = join(p.base, 'lan.pem')
  writeFileSync(certFile, 'placeholder')
  // Generate a real short-lived certificate with SAN for the selected address.
  const keyFile = join(p.base, 'lan.key')
  const { spawnSync } = await import('node:child_process')
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile,
    '-days', '1', '-subj', '/CN=factory-lan', '-addext', 'subjectAltName=IP:192.168.50.10'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  chmodSync(keyFile, 0o600)
  const pw = join(p.base, 'lan.pw')
  writeFileSync(pw, password + '\n', { mode: 0o600 })
  const fake = fakeLaunchd()
  let now = new Date()
  let ifaces = { en0: [{ address: '192.168.50.10', family: 'IPv4' }] }
  const manager = makeManager(p.env, fake, { now: () => now, interfaces: () => ifaces })
  const lan = { address: '192.168.50.10', certFile, keyFile, passwordFile: pw }
  await manager.start(p.root, { node: '/usr/bin/node', cli, lan })
  assert.equal((await manager.status(p.root)).state, 'running')
  now = new Date(Date.now() + 3 * 86400000)
  const expired = await manager.status(p.root)
  assert.equal(expired.state, 'unavailable')
  assert.match(expired.reason, /证书已过期/)
  assert.match(expired.recovery, /手动重启|停止.*启动/)
  now = new Date()
  ifaces = { en0: [{ address: '192.168.99.99', family: 'IPv4' }] }
  const moved = await manager.status(p.root)
  assert.equal(moved.state, 'unavailable')
  assert.match(moved.reason, /所选网卡地址已不在本机/)
  assert.match(moved.recovery, /手动重启/)
})

test('logs returns the local log path and lines without credentials', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  const started = await manager.start(p.root, { node: '/usr/bin/node', cli })
  const logs = await manager.logs(p.root, { lines: 10 })
  assert.equal(logs.log, started.log)
  assert.equal(logs.exists, true)
  assert.ok(logs.lines.length > 0)
  const text = readFileSync(logs.log, 'utf8')
  assert.ok(!text.includes(password))
  assert.ok(!/Authorization|Basic /i.test(text))
  assert.match(text, /start: project=/)
})

test('uninstall stops the service and removes the managed registration', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  const started = await manager.start(p.root, { node: '/usr/bin/node', cli })
  const result = await manager.uninstall(p.root)
  assert.equal(result.state, 'uninstalled')
  assert.equal(fake.job.registered, false)
  assert.equal(existsSync(join(p.env.FACTORY_HOME, 'services', started.label + '.json')), false)
  assert.equal((await manager.status(p.root)).state, 'not-installed')
  assert.equal(existsSync(started.log), true)
})

test('restart only restarts the selected service and reports running', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake)
  await manager.start(p.root, { node: '/usr/bin/node', cli })
  fake.job.exitCode = 1
  const restarted = await manager.restart(p.root, { node: '/usr/bin/node', cli })
  assert.equal(restarted.state, 'running')
  assert.equal(restarted.restarted, true)
})

test('non-macOS platforms refuse to manage background services', async t => {
  const p = project(t)
  const fake = fakeLaunchd()
  const manager = makeManager(p.env, fake, { platform: 'linux' })
  await assert.rejects(manager.start(p.root), /仅支持 macOS/)
  await assert.rejects(manager.status(p.root), /仅支持 macOS/)
})
