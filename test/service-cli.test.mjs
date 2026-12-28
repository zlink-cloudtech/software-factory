import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))

function workspace(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-svc-cli-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home')
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true })
  const root = join(base, 'project')
  mkdirSync(root)
  const env = { ...process.env, HOME: home, FACTORY_HOME: join(base, 'state') }
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', env })
  return { base, home, root, env, run }
}

test('service help documents the unified subcommands', t => {
  const w = workspace(t)
  const help = w.run('help').stdout
  assert.match(help, /factory service install\|start\|stop\|restart\|status\|logs\|uninstall\|port \[web\]/)
  assert.match(help, /--lan/)
  assert.match(help, /factory service start 首次单独使用/)
  assert.match(help, /--lan-password/)
})

test('service rejects unknown service names and missing action arguments with usage errors', t => {
  const w = workspace(t)
  assert.equal(w.run('service').status, 2)
  assert.match(w.run('service').stderr, /用法/)
  assert.equal(w.run('service', 'bogus', 'web').status, 2)
  assert.equal(w.run('service', 'start', 'planning').status, 2)
  assert.match(w.run('service', 'start', 'planning').stderr, /暂不支持的服务/)
  assert.equal(w.run('service', 'start').status, 2)
  assert.match(w.run('service', 'start').stderr, /指定服务名/)
  assert.equal(w.run('service', 'port', 'web').status, 2)
  assert.equal(w.run('service', 'status', 'web', '--lan').status, 2)
  assert.equal(w.run('web', '--lan').status, 2)
  assert.equal(w.run('web', '--lan-address', '10.0.0.1').status, 2)
})

test('service flow via CLI with injected launchd-free commands on macOS', { skip: process.platform !== 'darwin' }, t => {
  const w = workspace(t)
  // install registers without starting anything
  const install = w.run('service', 'install', 'web', '--port', '4600')
  assert.equal(install.status, 0, install.stderr)
  const installed = JSON.parse(install.stdout)
  assert.equal(installed.port, 4600)
  assert.equal(existsSync(join(w.env.FACTORY_HOME, 'services', installed.label + '.json')), true)
  assert.equal(existsSync(join(w.home, 'Library', 'LaunchAgents', installed.label + '.plist')), false)
  // status reports stopped before any start
  const status = JSON.parse(w.run('service', 'status', 'web').stdout)
  assert.equal(status.state, 'stopped')
  assert.equal(status.port, 4600)
  // logs point at the local file
  const logs = JSON.parse(w.run('service', 'logs', 'web').stdout)
  assert.equal(logs.log, installed.log)
  // uninstall removes the registration
  const removed = JSON.parse(w.run('service', 'uninstall', 'web').stdout)
  assert.equal(removed.state, 'uninstalled')
  assert.equal(existsSync(join(w.env.FACTORY_HOME, 'services', installed.label + '.json')), false)
  assert.equal(JSON.parse(w.run('service', 'status', 'web').stdout).state, 'not-installed')
})

test('service start fails safely when the configured port is occupied', { skip: process.platform !== 'darwin' }, async t => {
  const w = workspace(t)
  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  try {
    const port = probe.address().port
    w.run('service', 'install', 'web', '--port', String(port))
    const start = w.run('service', 'start', 'web')
    assert.notEqual(start.status, 0)
    assert.match(start.stderr, /端口 \d+ 已被其他进程占用/)
    assert.match(start.stderr, /不会终止占用者/)
    // The occupant is still alive and no logon item was registered.
    assert.equal(probe.listening, true)
    const label = JSON.parse(w.run('service', 'status', 'web').stdout).label
    assert.equal(existsSync(join(w.home, 'Library', 'LaunchAgents', label + '.plist')), false)
  } finally { await new Promise(resolve => probe.close(resolve)) }
})

test('foreground web with lan flags exits non-zero and prints no password for bad input', t => {
  const w = workspace(t)
  const result = w.run('web', '--lan', '--lan-address', '8.8.8.8', '--lan-cert', '/nonexistent/cert.pem',
    '--lan-key', '/nonexistent/key.pem', '--lan-password', '/nonexistent/password')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /私网/)
})
