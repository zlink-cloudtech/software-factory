import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { get as httpsGet } from 'node:https'
import { get as httpGet } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { serve } from '../src/web.mjs'
import { enqueue as add } from '../src/engine.mjs'

const password = 'Zq7mN2pX4vR8tK1wB5cD9fG3hJ6lS0aY'

const isPrivate = address => {
  const [a, b] = address.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}
const addresses = networkInterfaces()
// Prefer the main interface; virtual bridges may not route locally.
const lanAddress = ['en0', 'en1', 'en2', 'en3', 'en4', 'en5'].map(name => addresses[name])
  .concat(Object.values(addresses)).filter(Boolean).flat()
  .find(entry => entry.family === 'IPv4' && isPrivate(entry.address))?.address

function makeLan(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-lan-serve-')))
  const home = join(dir, 'home')
  mkdirSync(home)
  const original = { HOME: process.env.HOME, FACTORY_HOME: process.env.FACTORY_HOME }
  process.env.HOME = home
  process.env.FACTORY_HOME = join(home, 'factory')
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const certFile = join(dir, 'lan.pem'), keyFile = join(dir, 'lan.key'), pw = join(dir, 'lan.pw')
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile,
    '-days', '30', '-subj', '/CN=factory-lan', '-addext', 'subjectAltName=IP:' + lanAddress], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  writeFileSync(pw, password + '\n', { mode: 0o600 })
  chmodSync(keyFile, 0o600)
  chmodSync(certFile, 0o644)
  return { dir, home, root: join(dir, 'project'), certFile, keyFile, pw, ca: readFileSync(certFile) }
}

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? httpsGet : httpGet
    const req = client(url, options, res => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
  })
}

const basic = (user, pass) => 'Basic ' + Buffer.from(user + ':' + pass).toString('base64')

test('lan board listens only on the chosen private address over HTTPS with read-only access', { skip: !lanAddress }, async t => {
  const lan = makeLan(t)
  mkdirSync(join(lan.root, '.factory', 'state', 'queue'), { recursive: true })
  const ticket = { id: 'LAN-1', title: 'Lan ticket', body: 'b', dependsOn: [], createdAt: new Date().toISOString(), state: 'queued', attempt: 0, kind: 'software' }
  writeFileSync(join(lan.root, '.factory', 'state', 'queue', 'LAN-1.json'), JSON.stringify(ticket))
  const server = await serve(lan.root, { team: 'x' }, {
    port: 0, all: false,
    lan: { address: lanAddress, cert: lan.certFile, key: lan.keyFile, passwordFile: lan.pw }
  })
  t.after(() => server.close())
  const { address, port } = server.address()
  assert.equal(address, lanAddress)
  assert.notEqual(address, '0.0.0.0')
  assert.notEqual(address, '127.0.0.1')
  const origin = 'https://' + lanAddress + ':' + port
  const options = { ca: lan.ca, headers: { host: lanAddress + ':' + port, authorization: basic('factory', password) } }
  const page = await request(origin + '/', options)
  assert.equal(page.status, 200)
  assert.match(page.headers['content-type'], /text\/html/)
  const board = await request(origin + '/api/board', options)
  assert.equal(board.status, 200)
  assert.deepEqual(JSON.parse(board.body).tickets.map(t => t.id), ['LAN-1'])
  // No authentication and wrong password.
  const noAuth = await request(origin + '/api/board', { ca: lan.ca, headers: { host: lanAddress + ':' + port } })
  assert.equal(noAuth.status, 401)
  assert.match(noAuth.headers['www-authenticate'], /^Basic realm="factory"/)
  const wrong = await request(origin + '/api/board', { ca: lan.ca, headers: { host: lanAddress + ':' + port, authorization: basic('factory', 'wrong') } })
  assert.equal(wrong.status, 401)
  const wrongUser = await request(origin + '/api/board', { ca: lan.ca, headers: { host: lanAddress + ':' + port, authorization: basic('admin', password) } })
  assert.equal(wrongUser.status, 401)
  // Write methods are refused after authentication.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const write = await request(origin + '/api/board', { ...options, method })
    assert.equal(write.status, 405, method)
  }
  // Illegitimate Host and cross-site Origin.
  // The client validates the certificate against Host, so skip only the client-side check for this case.
  const badHost = await request(origin + '/api/board', { ca: lan.ca, rejectUnauthorized: false, servername: '',
    headers: { host: 'evil.invalid', authorization: basic('factory', password) } })
  assert.equal(badHost.status, 403)
  const badOrigin = await request(origin + '/api/board', { ca: lan.ca, headers: { host: lanAddress + ':' + port, origin: 'https://evil.invalid', authorization: basic('factory', password) } })
  assert.equal(badOrigin.status, 403)
  // The loopback port is not the LAN listener.
  const local = await request(`http://127.0.0.1:${port}/api/board`).catch(error => ({ status: 'connection-refused', error }))
  assert.equal(local.status, 'connection-refused')
  // Serving only the current project: --all style query is refused.
  const multi = await request(origin + '/api/board?project=x', options)
  assert.equal(multi.status, 404)
  // Replacing the certificate file does not hot-reload: the running server keeps
  // the material read at startup until it is restarted.
  const before = readFileSync(lan.certFile, 'utf8')
  const otherKey = join(lan.dir, 'other.key'), otherCert = join(lan.dir, 'other.pem')
  assert.equal(spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', otherKey, '-out', otherCert,
    '-days', '30', '-subj', '/CN=other', '-addext', 'subjectAltName=IP:' + lanAddress], { encoding: 'utf8' }).status, 0)
  writeFileSync(lan.certFile, readFileSync(otherCert))
  const afterSwap = await request(origin + '/api/board', options)
  assert.equal(afterSwap.status, 200)
  const seen = await new Promise((resolve, reject) => {
    const req = httpsGet(origin + '/api/board', { ca: lan.ca, rejectUnauthorized: false, headers: { host: lanAddress + ':' + port, authorization: basic('factory', password) } }, res => { res.resume(); res.on('end', () => resolve(req.socket.getPeerCertificate())) })
    req.on('error', reject)
  })
  assert.equal(seen.subject.CN, 'factory-lan')
  // No new listener appears after the address disappears from the host.
  assert.equal(server.address().address, lanAddress)
  writeFileSync(lan.certFile, before)
})

test('lan board refuses to start when another project already holds the lan lock', async t => {
  const lan = makeLan(t)
  mkdirSync(lan.root)
  const first = await serve(lan.root, {}, { port: 0, lan: { address: lanAddress, cert: lan.certFile, key: lan.keyFile, passwordFile: lan.pw } })
  t.after(() => first.close())
  const other = join(lan.dir, 'other')
  mkdirSync(other)
  await assert.rejects(serve(other, {}, { port: 0, lan: { address: lanAddress, cert: lan.certFile, key: lan.keyFile, passwordFile: lan.pw } }),
    /另一个项目已开启局域网看板/)
  const lock = JSON.parse(readFileSync(join(process.env.FACTORY_HOME, 'web-lan.lock'), 'utf8'))
  assert.equal(lock.root, lan.root)
  assert.ok(!JSON.stringify(lock).includes(password))
  await new Promise(resolve => first.close(resolve))
  assert.equal(existsSync(join(process.env.FACTORY_HOME, 'web-lan.lock')), false)
})

test('lan board rejects invalid configuration before creating any listener', async t => {
  const lan = makeLan(t)
  mkdirSync(lan.root)
  await assert.rejects(serve(lan.root, {}, { port: 0, lan: { address: '8.8.8.8', cert: lan.certFile, key: lan.keyFile, passwordFile: lan.pw } }), /私网/)
  await assert.rejects(serve(lan.root, {}, { port: 0, lan: { address: lanAddress, cert: lan.certFile, key: lan.keyFile, passwordFile: join(lan.dir, 'nope') } }), /不存在/)
  assert.equal(existsSync(join(process.env.FACTORY_HOME, 'web-lan.lock')), false)
})

test('foreground web command keeps default behavior without the lan option', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-web-default-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  mkdirSync(join(root, '.factory', 'state', 'queue'), { recursive: true })
  writeFileSync(join(root, '.factory', 'config.json'), JSON.stringify({ team: 'standard', runner: 'codex' }))
  writeFileSync(join(root, '.factory', 'state', 'queue', 'DEF-1.json'), JSON.stringify({ id: 'DEF-1', title: 'Default', body: 'b', dependsOn: [], createdAt: new Date().toISOString(), state: 'queued', attempt: 0, kind: 'software' }))
  const cli = new URL('../bin/factory.mjs', import.meta.url).pathname
  const child = spawn(process.execPath, [cli, '--state-dir', join(base, 'state'), 'web', '--current', '--port', '0'], { cwd: root })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  const output = await new Promise(resolve => child.stdout.once('data', d => resolve(d.toString())))
  const url = output.match(/http:\/\/127\.0\.0\.1:(\d+)\//)
  assert.ok(url)
  const board = await request(`http://127.0.0.1:${url[1]}/api/board`)
  assert.equal(board.status, 200)
  assert.equal((await request(`http://127.0.0.1:${url[1]}/api/board`, { method: 'POST' })).status, 405)
  const exit = new Promise(resolve => child.once('exit', code => resolve(code)))
  child.kill('SIGINT')
  assert.equal(await exit, 0)
  // The port is released after SIGINT.
  await new Promise((resolve, reject) => {
    const probe = createNetServer()
    probe.once('error', reject)
    probe.listen(Number(url[1]), '127.0.0.1', () => probe.close(resolve))
  })
})

test('lan password never appears in error output', async t => {
  const lan = makeLan(t)
  mkdirSync(lan.root)
  const cli = new URL('../bin/factory.mjs', import.meta.url).pathname
  const result = spawnSync(process.execPath, [cli, 'web', '--lan', '--lan-address', '8.8.8.8', '--lan-cert', lan.certFile,
    '--lan-key', lan.keyFile, '--lan-password', lan.pw], { cwd: lan.root, encoding: 'utf8', env: { ...process.env } })
  assert.notEqual(result.status, 0)
  assert.ok(!result.stdout.includes(password) && !result.stderr.includes(password))
  assert.match(result.stderr, /私网/)
})
