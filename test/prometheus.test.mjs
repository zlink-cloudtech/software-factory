import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, get } from 'node:http'
import { once } from 'node:events'
import { prometheus, queryUrl, sampleCount, QUERY } from '../src/prometheus.mjs'
import { serve } from '../src/web.mjs'

const SECRET = 'remote-private-marker'
const vector = value => JSON.stringify({status:'success',data:{resultType:'vector',
  result:value === undefined ? [] : [{metric:{instance:SECRET},value:[1700000000,value]}]}})

// A loopback Prometheus stand-in. Each request is recorded and answered by `reply`.
async function backend(t, reply) {
  const calls = []
  const server = createServer((req, res) => { calls.push(req.url); reply(req, res) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  return { calls, url: 'http://127.0.0.1:' + server.address().port }
}
const json = body => (req, res) => { res.writeHead(200, {'content-type':'application/json'}); res.end(body) }

function workspace(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'factory-prom-')))
  const original = { HOME: process.env.HOME, FACTORY_HOME: process.env.FACTORY_HOME,
    FACTORY_PROMETHEUS_URL: process.env.FACTORY_PROMETHEUS_URL }
  process.env.HOME = home
  process.env.FACTORY_HOME = join(home, 'factory')
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  mkdirSync(join(home, 'project'))
  return join(home, 'project')
}

async function board(t, prometheusUrl) {
  const root = workspace(t)
  if (prometheusUrl === undefined) delete process.env.FACTORY_PROMETHEUS_URL
  else process.env.FACTORY_PROMETHEUS_URL = prometheusUrl
  const server = await serve(root, {}, { port: 0 })
  t.after(() => { server.closeAllConnections(); server.close() })
  return 'http://127.0.0.1:' + server.address().port
}

test('address constraints and the fixed query', () => {
  assert.equal(queryUrl(undefined), null)
  assert.equal(queryUrl(''), null)
  assert.equal(queryUrl('not a url'), null)
  assert.equal(queryUrl('http://prometheus.example:9090'), null, 'remote plaintext rejected')
  assert.equal(queryUrl('https://user:pw@prometheus.example'), null, 'userinfo rejected')
  assert.equal(queryUrl('https://prometheus.example/?query=up'), null, 'query rejected')
  assert.equal(queryUrl('https://prometheus.example/#x'), null, 'fragment rejected')
  assert.equal(queryUrl('file:///etc/passwd'), null)
  for (const base of ['http://127.0.0.1:9090', 'http://localhost:9090/', 'http://[::1]:9090', 'https://prometheus.example/prom/']) {
    const url = new URL(queryUrl(base))
    assert.match(url.pathname, /\/api\/v1\/query$/)
    assert.deepEqual([...url.searchParams.keys()], ['query'])
    assert.equal(url.searchParams.get('query'), QUERY)
  }
  // Matches the OTLP name of the factory.stage.duration histogram in src/telemetry.mjs.
  assert.equal(QUERY, 'sum(increase(factory_stage_duration_milliseconds_count{job="software-factory"}[48h]))')
})

test('only a well-formed vector yields a non-negative integer', () => {
  assert.equal(sampleCount(vector('41.6')), 42)
  assert.equal(sampleCount(vector()), 0)
  assert.equal(sampleCount(vector('-1')), null)
  assert.equal(sampleCount(vector('NaN')), null)
  assert.equal(sampleCount(vector('+Inf')), null)
  assert.equal(sampleCount(vector('1e400')), null)
  assert.equal(sampleCount(vector(7)), null)
  assert.equal(sampleCount(JSON.stringify({status:'error',error:SECRET})), null)
  assert.equal(sampleCount(JSON.stringify({status:'success',data:{resultType:'scalar',result:[0,'3']}})), null)
  const two = JSON.parse(vector('1')); two.data.result.push(two.data.result[0])
  assert.equal(sampleCount(JSON.stringify(two)), null)
})

test('client reads the fixed query and caches the result', async t => {
  const { calls, url } = await backend(t, json(vector('12')))
  let now = 0
  const client = prometheus(url, { now: () => now, cacheMs: 1000 })
  assert.deepEqual(await client.read(), { status:'ok', samples:12 })
  await Promise.all([client.read(), client.read()])
  assert.equal(calls.length, 1)
  now = 1000
  await client.read()
  assert.equal(calls.length, 2)
  assert.equal(new URL(calls[0], url).searchParams.get('query'), QUERY)
  assert.equal(prometheus(undefined), null)
  assert.equal(prometheus('http://prometheus.example'), null)
})

test('redirects, errors, oversized bodies and timeouts are unavailable', async t => {
  const { calls: followed, url: target } = await backend(t, json(vector('5')))
  const cases = [
    (req, res) => { res.writeHead(302, { location: target + '/api/v1/query' }); res.end() },
    (req, res) => { res.writeHead(500); res.end(SECRET) },
    (req, res) => { res.writeHead(200); res.end('not json ' + SECRET) },
    (req, res) => { res.writeHead(200); res.end(vector('1') + ' '.repeat(70 * 1024)) },
    (req, res) => { res.writeHead(200); res.write(' '.repeat(40 * 1024)); res.end(' '.repeat(40 * 1024)) },
    (req, res) => { res.writeHead(200); res.write('{') }
  ]
  for (const reply of cases) {
    const { url } = await backend(t, reply)
    const started = Date.now()
    assert.deepEqual(await prometheus(url, { timeoutMs: 200, cacheMs: 0 }).read(), { status:'unavailable' })
    assert.ok(Date.now() - started < 2000)
  }
  assert.equal(followed.length, 0, 'redirect not followed')
  const refused = prometheus('http://127.0.0.1:1', { timeoutMs: 200 })
  assert.deepEqual(await refused.read(), { status:'unavailable' })
  const thrown = prometheus('https://prometheus.example', { fetch: () => { throw Error(SECRET) } })
  assert.deepEqual(await thrown.read(), { status:'unavailable' })
})

test('without configuration the endpoint is absent and the board is unchanged', async t => {
  const url = await board(t, undefined)
  assert.equal((await fetch(url + '/api/telemetry')).status, 404)
  assert.equal((await fetch(url + '/api/board')).status, 200)
  const invalid = await board(t, 'http://prometheus.example:9090')
  assert.equal((await fetch(invalid + '/api/telemetry')).status, 404)
})

test('board endpoint returns only the sanitized count', async t => {
  const { calls, url: prom } = await backend(t, json(vector('3.4')))
  const url = await board(t, prom)
  const res = await fetch(url + '/api/telemetry')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const raw = await res.text()
  assert.deepEqual(JSON.parse(raw), { samples: 3 })
  assert.ok(!raw.includes(SECRET) && !raw.includes('127.0.0.1'))
  // No client-supplied parameters, no other methods, and the dashboard Host rules apply.
  assert.equal((await fetch(url + '/api/telemetry?query=up')).status, 404)
  assert.equal((await fetch(url + '/api/telemetry?url=' + encodeURIComponent(prom))).status, 404)
  assert.equal((await fetch(url + '/api/telemetry', { method: 'POST' })).status, 405)
  assert.equal((await fetch(url + '/api/telemetry', { headers: { origin: 'https://other.invalid' } })).status, 403)
  const host = await new Promise((resolve, reject) => {
    get(url + '/api/telemetry', { headers: { host: 'attacker.invalid' } }, r => { r.resume(); resolve(r.statusCode) }).on('error', reject)
  })
  assert.equal(host, 403)
  assert.equal(calls.length, 1)
})

test('a failing or hanging backend never affects the local board', async t => {
  const { url: prom } = await backend(t, (req, res) => { res.writeHead(500); res.end(SECRET + ' ' + req.url) })
  const url = await board(t, prom)
  const res = await fetch(url + '/api/telemetry')
  assert.equal(res.status, 503)
  const raw = await res.text()
  assert.ok(!raw.includes(SECRET) && !raw.includes('query'))
  const { url: hanging } = await backend(t, () => {})
  const slow = await board(t, hanging)
  const pending = fetch(slow + '/api/telemetry')
  const started = Date.now()
  assert.equal((await fetch(slow + '/api/board')).status, 200)
  assert.ok(Date.now() - started < 1000)
  const late = await pending
  assert.equal(late.status, 503)
  assert.equal(await late.text(), 'Telemetry unavailable')
})
