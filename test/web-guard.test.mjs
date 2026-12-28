import test from 'node:test'
import assert from 'node:assert/strict'
import { basicAllowed, basicChallenge, basicCredentials, hostAllowed, isPrivateIPv4, lanSourceAllowed, methodAllowed, peerAddress } from '../src/web-guard.mjs'

const password = 'a'.repeat(32)

test('private IPv4 detection accepts only RFC 1918 ranges', () => {
  for (const address of ['10.0.0.1', '10.255.255.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255'])
    assert.equal(isPrivateIPv4(address), true, address)
  for (const address of ['8.8.8.8', '172.15.255.255', '172.32.0.1', '192.169.0.1', '127.0.0.1', '::1', 'fe80::1', '169.254.1.1', '0.0.0.0', 'not-an-ip', ''])
    assert.equal(isPrivateIPv4(address), false, address)
})

test('peer address normalizes IPv4-mapped IPv6 and ignores proxy headers', () => {
  assert.equal(peerAddress('::ffff:192.168.1.5'), '192.168.1.5')
  assert.equal(peerAddress('::FFFF:10.0.0.2'), '10.0.0.2')
  assert.equal(peerAddress('192.168.1.5'), '192.168.1.5')
  assert.equal(lanSourceAllowed({ remoteAddress: '192.168.1.5' }), true)
  assert.equal(lanSourceAllowed({ remoteAddress: '::ffff:172.16.4.2' }), true)
  // A public peer with forwarding headers claiming a private source stays untrusted.
  const forged = { remoteAddress: '203.0.113.9', headers: { 'x-forwarded-for': '10.0.0.1', forwarded: 'for=10.0.0.1', 'x-real-ip': '192.168.1.5' } }
  assert.equal(lanSourceAllowed(forged), false)
  assert.equal(lanSourceAllowed({}), false)
  assert.equal(lanSourceAllowed(null), false)
})

test('host guard checks loopback in default mode and the listen address in lan mode', () => {
  const request = (mode, { host, origin, localAddress = '127.0.0.1', localPort = 4317, headers = {} }) =>
    hostAllowed({ headers: { host, ...(origin ? { origin } : {}), ...headers }, socket: { localAddress, localPort } }, mode)
  assert.equal(request('local', { host: '127.0.0.1:4317' }), true)
  assert.equal(request('local', { host: 'localhost:4317' }), true)
  assert.equal(request('local', { host: '192.168.1.20:4317', localAddress: '192.168.1.20' }), false)
  assert.equal(request('local', { host: 'attacker.invalid' }), false)
  assert.equal(request('local', { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317' }), true)
  assert.equal(request('local', { host: '127.0.0.1:4317', origin: 'https://other.invalid' }), false)
  assert.equal(request('local', { host: '127.0.0.1:4317', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'empty' } }), false)
  assert.equal(request('local', { host: '127.0.0.1:4317', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' } }), true)
  assert.equal(request('lan', { host: '192.168.1.20:8443', localAddress: '192.168.1.20', localPort: 8443 }), true)
  assert.equal(request('lan', { host: '192.168.1.20:8443', origin: 'https://192.168.1.20:8443', localAddress: '192.168.1.20', localPort: 8443 }), true)
  assert.equal(request('lan', { host: '192.168.1.20:8443', origin: 'http://192.168.1.20:8443', localAddress: '192.168.1.20', localPort: 8443 }), false)
  assert.equal(request('lan', { host: '192.168.1.21:8443', localAddress: '192.168.1.20', localPort: 8443 }), false)
  assert.equal(request('lan', { host: '127.0.0.1:8443', localAddress: '192.168.1.20', localPort: 8443 }), false)
})

test('basic credentials compare the fixed factory user in constant time', () => {
  const header = value => 'Basic ' + Buffer.from(value).toString('base64')
  assert.deepEqual(basicCredentials(header('factory:' + password)), { user: 'factory', password })
  assert.equal(basicCredentials('Bearer x'), null)
  assert.equal(basicCredentials(undefined), null)
  assert.equal(basicAllowed(header('factory:' + password), password), true)
  assert.equal(basicAllowed(header('factory:' + password), ''), false)
  assert.equal(basicAllowed(header('factory:wrong'), password), false)
  assert.equal(basicAllowed(header('other:' + password), password), false)
  assert.equal(basicAllowed(header(password), password), false)
  assert.equal(basicAllowed(undefined, password), false)
  assert.equal(basicAllowed('Basic !!!not-base64!!!', password), false)
  assert.match(basicChallenge(), /^Basic realm="factory"/)
})

test('only GET is accepted by the read-only board', () => {
  assert.equal(methodAllowed('GET'), true)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'get', undefined]) assert.equal(methodAllowed(method), false)
})
