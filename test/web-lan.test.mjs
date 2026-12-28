import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { acquireLanLock, addressOnHost, describeCertificate, lanHealth, normalizePassword, readLanLock, releaseLanLock, validateLanConfig } from '../src/web-lan.mjs'

const password = 'Zq7mN2pX4vR8tK1wB5cD9fG3hJ6lS0aY' // 32 printable ASCII chars

function cert(t, { address = '192.168.50.10', name = 'lan' } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-lan-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const key = join(dir, name + '.key')
  const certFile = join(dir, name + '.pem')
  const pw = join(dir, name + '.pw')
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', certFile, '-days', '30', '-subj', '/CN=factory-lan']
  if (address) args.push('-addext', 'subjectAltName=IP:' + address)
  const r = spawnSync('openssl', args, { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  writeFileSync(pw, password + '\n', { mode: 0o600 })
  chmodSync(key, 0o600)
  chmodSync(certFile, 0o644)
  return { dir, key, cert: certFile, pw }
}

const interfaces = () => ({ en0: [{ address: '192.168.50.10', family: 'IPv4' }], lo0: [{ address: '127.0.0.1', family: 'IPv4' }] })
const deps = (now = new Date()) => ({ interfaces, now: () => now, uid: () => process.getuid() })

test('valid configuration yields in-memory material without exposing the password', t => {
  const c = cert(t)
  const result = validateLanConfig({ address: '192.168.50.10', cert: c.cert, key: c.key, passwordFile: c.pw }, deps())
  assert.equal(result.address, '192.168.50.10')
  assert.equal(result.password, password)
  assert.ok(result.validFrom < result.validTo)
  assert.ok(!JSON.stringify({ ...result, password: undefined }).includes(password))
})

test('lan configuration rejects every unsafe input with a readable reason', t => {
  const c = cert(t, { address: '192.168.50.10' })
  const cases = [
    ['非私网地址', '8.8.8.8', { ...c }],
    ['非本机地址', '192.168.50.99', { ...c }],
    ['SAN 不匹配', '192.168.50.10', { ...cert(t, { address: '192.168.50.11', name: 'san' }) }]
  ]
  for (const [name, address, files] of cases) {
    assert.throws(() => validateLanConfig({ address, cert: files.cert, key: files.key, passwordFile: files.pw }, deps()), /私网|本机/ , name)
  }
  // Expired certificate.
  const expired = cert(t, { address: '192.168.50.10', name: 'exp' })
  assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: expired.cert, key: expired.key, passwordFile: expired.pw },
    deps(new Date(Date.now() + 40 * 86400000))), /已过期/)
  // Not-yet-valid certificate.
  const future = cert(t, { address: '192.168.50.10', name: 'fut' })
  assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: future.cert, key: future.key, passwordFile: future.pw },
    deps(new Date(Date.now() - 40 * 86400000))), /尚未生效/)
  // Permissions too open.
  const open = cert(t, { address: '192.168.50.10', name: 'open' })
  chmodSync(open.key, 0o644)
  assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: open.cert, key: open.key, passwordFile: open.pw }, deps()), /权限/)
  chmodSync(open.pw, 0o640)
  assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: open.cert, key: open.key, passwordFile: open.pw }, deps()), /权限/)
  // Password rules.
  for (const [content, pattern] of [['a'.repeat(31), /长度/], ['a'.repeat(257), /长度/], ['a'.repeat(33) + ' ', /空白/], ['a'.repeat(33) + 'é', /非 ASCII/], ['a'.repeat(40) + '\n\n', /空白/]]) {
    const bad = cert(t, { address: '192.168.50.10', name: 'pw' + content.length })
    writeFileSync(bad.pw, content, { mode: 0o600 })
    assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: bad.cert, key: bad.key, passwordFile: bad.pw }, deps()), pattern)
  }
  // Missing and malformed files.
  assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: join(c.dir, 'missing.pem'), key: c.key, passwordFile: c.pw }, deps()), /不存在/)
  const broken = cert(t, { address: '192.168.50.10', name: 'broken' })
  writeFileSync(broken.cert, 'not a pem', { mode: 0o600 })
  assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: broken.cert, key: broken.key, passwordFile: broken.pw }, deps()), /无法解析/)
  const mismatched = cert(t, { address: '192.168.50.10', name: 'pair' })
  const other = cert(t, { address: '192.168.50.10', name: 'other' })
  assert.throws(() => validateLanConfig({ address: '192.168.50.10', cert: mismatched.cert, key: other.key, passwordFile: mismatched.pw }, deps()), /不匹配/)
})

test('password normalization trims one trailing newline and rejects whitespace', () => {
  assert.equal(normalizePassword(Buffer.from(password + '\n')).toString('latin1'), password)
  assert.equal(normalizePassword(Buffer.from(password + '\r\n')).toString('latin1'), password)
  assert.equal(normalizePassword(Buffer.from(password + ' ')), null)
  assert.equal(normalizePassword(Buffer.from('a'.repeat(31) + '\t')), null)
})

test('certificate status reports expiry and host address changes without touching listeners', t => {
  const c = cert(t, { address: '192.168.50.10' })
  assert.equal(describeCertificate(c.cert, new Date()).valid, true)
  const expired = describeCertificate(c.cert, new Date(Date.now() + 40 * 86400000))
  assert.equal(expired.valid, false)
  assert.match(expired.reason, /已过期/)
  const health = lanHealth({ address: '192.168.50.10', certFile: c.cert }, deps())
  assert.equal(health.ok, true)
  const moved = lanHealth({ address: '192.168.50.10', certFile: c.cert }, { interfaces: () => ({ en0: [{ address: '192.168.50.20', family: 'IPv4' }] }), now: () => new Date() })
  assert.equal(moved.ok, false)
  assert.match(moved.reason, /地址已不在本机/)
  assert.equal(addressOnHost('192.168.50.10', interfaces()), true)
  assert.equal(addressOnHost('10.0.0.5', interfaces()), false)
})

test('lan lock allows only one project and reclaims stale records', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-lock-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = acquireLanLock(dir, { root: '/proj/a', pid: 100, isAlive: () => true })
  assert.equal(first.path, join(dir, 'web-lan.lock'))
  const reread = acquireLanLock(dir, { root: '/proj/a', pid: 100, isAlive: () => true })
  assert.equal(reread.reentrant, true)
  assert.throws(() => acquireLanLock(dir, { root: '/proj/b', pid: 200, isAlive: () => true }), /另一个项目已开启局域网看板/)
  assert.ok(!readFileSync(first.path, 'utf8').includes(password))
  releaseLanLock(first)
  assert.equal(readLanLock(dir), null)
  // A stale lock held by an exited process is reclaimed.
  const stale = acquireLanLock(dir, { root: '/proj/a', pid: 101, isAlive: () => true })
  const taken = acquireLanLock(dir, { root: '/proj/b', pid: 202, isAlive: pid => pid !== 101 })
  assert.equal(taken.root, '/proj/b')
  releaseLanLock(taken)
  assert.ok(stale)
})
