import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { get } from 'node:http'
import { enqueue } from '../src/engine.mjs'
import { serve } from '../src/web.mjs'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-web-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

async function start(t, root, config = {}) {
  const server = await serve(root, config, { port: 0 })
  t.after(() => server.close())
  const { address, port } = server.address()
  assert.equal(address, '127.0.0.1')
  return 'http://' + address + ':' + port
}

test('local board is live, read-only, and excludes private evidence and paths', async t => {
  const root = workspace(t)
  writeFileSync(join(root, 'README.md'), 'SECRET')
  const url = await start(t, root, {
    team: 'gateway', runner: 'dsh', command: ['SECRET'], knowledge: [
      { kind: 'product', root, entry: 'README.md', required: true },
      { kind: 'architecture', root, entry: '../SECRET/README.md' }
    ]
  }) + '/api/board'
  const first = await (await fetch(url)).json()
  assert.equal(first.stats.total, 0)
  assert.equal(existsSync(join(root, '.factory')), false)
  assert.deepEqual(first.knowledge, [
    { kind: 'product', entry: 'README.md', required: true, available: true },
    { kind: 'architecture', entry: 'README.md', required: false, available: false }
  ])
  const ticket = enqueue(root, { id: 'GW-1', title: '请求 token=SECRET', body: 'SECRET' })
  enqueue(root, { id: 'GW-2', title: '部署', dependsOn: ['GW-1'] })
  const queue = join(root, '.factory/state/queue/GW-1.json')
  writeFileSync(queue, JSON.stringify({ ...ticket, error: 'SECRET', state: 'held', stage: 'held', attempt: 1 }))
  const dir = join(root, '.factory/state/runs/GW-1/1')
  mkdirSync(dir, { recursive: true })
  const events = ['start', 'review', 'repair', 'review', 'approve', 'held'].map((stage, i) =>
    JSON.stringify({ at: ticket.createdAt, stage, round: Number(i > 1), error: 'SECRET' }))
  writeFileSync(join(dir, 'events.jsonl'), events.join('\n') + '\n{"broken"')
  writeFileSync(join(dir, '1-review.json'), JSON.stringify({ text: 'SECRET', verdict: 'PASS' }))
  writeFileSync(join(dir, '1-approve.json'), JSON.stringify({ text: 'SECRET', verdict: 'HOLD' }))
  const response = await fetch(url)
  const body = await response.text()
  assert.ok(!body.includes(root) && !body.includes('SECRET'))
  const { stats, tickets } = JSON.parse(body)
  assert.deepEqual(stats, {
    total: 2, queued: 1, running: 0, merged: 0, failed: 0, held: 1,
    repairs: 1, reviews: 2, approvalHolds: 1, firstPass: 0
  })
  assert.equal(tickets[0].review, 'PASS')
  assert.equal(tickets[0].approval, 'HOLD')
  assert.equal(tickets[0].round, 1)
  assert.deepEqual(tickets[1].dependsOn, ['GW-1'])
  assert.equal(readFileSync(queue, 'utf8').includes('SECRET'), true)
})

test('foreign hosts, frames, writes, arbitrary paths and linked records are rejected', async t => {
  const root = workspace(t)
  const url = await start(t, root)
  const api = url + '/api/board'
  const rejected = await new Promise((resolve, reject) => {
    get(api, { headers: { host: 'attacker.invalid' } }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject)
  })
  assert.equal(rejected, 403)
  assert.equal((await fetch(api, { headers: { origin: 'https://other.invalid' } })).status, 403)
  assert.equal((await fetch(api, { method: 'POST' })).status, 405)
  assert.equal((await fetch(url + '/.factory/config.json')).status, 404)
  const response = await fetch(api)
  assert.equal(response.headers.get('x-frame-options'), 'DENY')
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('access-control-allow-origin'), null)
  enqueue(root, { id: 'GW', title: 'x' })
  const file = join(root, '.factory/state/queue/GW.json')
  symlinkSync(file, join(root, '.factory/state/queue/linked.json'))
  const invalid = await fetch(api)
  assert.equal(invalid.status, 503)
  assert.equal(await invalid.text(), 'Board unavailable')
})

test('factory web CLI reports the assigned loopback URL and serves the local page', { timeout: 10000 }, async t => {
  const cwd = workspace(t)
  const command = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
  assert.match(command('help').stdout, /factory web/)
  assert.equal(command('web', '--port', '65536').status, 2)
  assert.equal(command('web', '--host', '0.0.0.0').status, 2)
  assert.equal(command('init').status, 0)
  const child = spawn(process.execPath, [cli, 'web', '--port', '0'], { cwd })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  const [output] = await once(child.stdout, 'data')
  const url = output.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
  assert.ok(url)
  assert.equal((await fetch(url + 'api/board')).status, 200)
  const page = await fetch(url)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  assert.match(await page.text(), /api\/board/)
  const exit = once(child, 'exit')
  child.kill('SIGINT')
  assert.equal((await exit)[0], 0)
})
