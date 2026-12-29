import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { get } from 'node:http'
import { enqueue as add } from '../src/engine.mjs'
import { serve } from '../src/web.mjs'
import { saveTicket, storage } from '../src/storage.mjs'
import { importActivity } from '../src/activity.mjs'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
function workspace(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'factory-web-')))
  const root = join(home, 'project')
  const original = { HOME: process.env.HOME, FACTORY_HOME: process.env.FACTORY_HOME }
  process.env.HOME = home
  process.env.FACTORY_HOME = join(home, 'factory')
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  mkdirSync(root)
  return root
}

// Hand-edited queue records exercise the legacy file backend.
function enqueue(root, ticket) {
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  return add(root, ticket)
}

async function start(t, root, config = {}, all = false) {
  const server = await serve(root, config, { port: 0, all })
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
  assert.equal(first.deliveryMode, 'local')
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
    planned: 0, candidate: 0, 'needs-clarification': 0, 'needs-human': 0, 'merge-queued': 0, 'pr-ready': 0, 'pr-open': 0, rejected: 0,
    repairs: 1, reviews: 2, approvalHolds: 1, firstPass: 0
  })
  assert.equal(tickets[0].review, 'PASS')
  assert.equal(tickets[0].approval, 'HOLD')
  assert.equal(tickets[0].round, 1)
  assert.deepEqual(tickets[1].dependsOn, ['GW-1'])
  assert.equal(readFileSync(queue, 'utf8').includes('SECRET'), true)
})

test('board history is project-local, read-only and expires when a ticket changes', async t => {
  const root = workspace(t)
  const api = await start(t, root, {}, true) + '/api/board'
  const read = async () => (await fetch(api)).json()
  const updatedAt = new Date().toISOString()
  const held = { state: 'held', attempt: 2, updatedAt }
  const records = []
  for (const name of ['one', 'two']) {
    const dir = join(root, name)
    mkdirSync(dir)
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0)
    const old = { ...add(dir, { id: 'OLD', title: name }), ...held }
    const store = storage(dir)
    saveTicket(store, old)
    records.push({ dir, store, old })
  }
  const { dir, store, old } = records[0]
  const notes = { OLD: { ...held, reason: 'superseded', by: 'PLAN', comment: 'SECRET' } }
  for (const [id, state, reason] of [
    ['PLAN', 'planned', 'delivered'], ['CHECK', 'held', 'verify'], ['DONE', 'merged', 'closed'],
    ['WORK', 'running', 'delivered'], ['WAIT', 'needs-human', 'delivered'], ['BAD', 'failed', 'SECRET']
  ]) {
    const ticket = add(dir, { id, title: id })
    saveTicket(store, { ...ticket, ...held, state, issue: { number: id === 'PLAN' ? 18 : 'SECRET', url: 'SECRET' } })
    notes[id] = { ...held, state, reason, pr: 9 }
  }
  const file = join(store.dir, 'board-history.json')
  const update = () => writeFileSync(file, JSON.stringify(notes))
  update()
  const data = await read()
  assert.doesNotMatch(JSON.stringify(data), /SECRET/)
  assert.equal(data.stats.total, 8)
  assert.equal(data.currentStats.total, 4)
  assert.equal(data.historyStats.total, 4)
  assert.equal(data.currentStats.held, 1)
  const first = data.tickets.find(row => row.id === 'OLD' && row.title === 'one')
  assert.deepEqual(first.history, { reason: 'superseded', by: 'PLAN' })
  assert.deepEqual(data.tickets.find(row => row.id === 'CHECK').history, { reason: 'verify', pr: 9 })
  assert.equal(data.tickets.find(row => row.id === 'PLAN').issueNumber, 18)
  const filtered = await (await fetch(api + '?project=' + first.projectId)).json()
  assert.equal(filtered.currentStats.held, 0)
  assert.equal(filtered.historyStats.held, 2)
  for (const change of [{ attempt: 3 }, { state: 'failed' }, { updatedAt: '2020-01-01T00:00:00.000Z' }]) {
    saveTicket(store, { ...old, ...change })
    assert.equal((await read()).historyStats.total, 3)
  }
  saveTicket(store, old)
  notes.OLD.by = 'UNKNOWN'
  notes.PLAN.pr = 'SECRET'
  update()
  assert.equal((await read()).historyStats.total, 2)
  writeFileSync(file, '{')
  assert.equal((await read()).historyStats, undefined)
  rmSync(file)
  writeFileSync(join(root, 'linked'), JSON.stringify(notes))
  symlinkSync(join(root, 'linked'), file)
  assert.equal((await read()).historyStats, undefined)
  rmSync(file)
  assert.equal((await read()).stats.held, 3)
})

test('blocker categories are limited to known failures in the current attempt', async t => {
  const root = workspace(t)
  const api = await start(t, root) + '/api/board'
  const ticket = enqueue(root, { id: 'BLOCK', title: 'Build' })
  const dir = join(root, '.factory/state/runs/BLOCK/1')
  mkdirSync(dir, { recursive: true })
  const diagnostic = message => writeFileSync(join(dir, 'error.json'), JSON.stringify({ stage: 'build', message }))
  async function reason(state, error, attempt = 1) {
    saveTicket(storage(root), { ...ticket, state, error, attempt })
    const body = await (await fetch(api)).text()
    assert.doesNotMatch(body, /SECRET|1800000|error\.json/)
    return JSON.parse(body).tickets[0].blocker
  }
  const failure = 'build 执行失败，详情见 error.json'
  assert.equal(await reason('held', 'Protected path: SECRET'), 'protected-path')
  assert.equal(await reason('running', 'Protected path: SECRET'), null)
  diagnostic('build 超时 (1800000 ms)')
  assert.equal(await reason('failed', failure), 'build-timeout')
  assert.equal(await reason('failed', failure, 2), null)
  diagnostic('build 超时 (1800000 ms) SECRET')
  assert.equal(await reason('failed', failure), null)
})

test('room dispatch progress joins only existing roles in the current attempt and round', async t => {
  const root = workspace(t)
  const api = await start(t, root) + '/api/board'
  const ticket = enqueue(root, { id: 'JOB', title: '开发' })
  const queue = join(root, '.factory/state/queue/JOB.json')
  const save = state => writeFileSync(queue, JSON.stringify({ ...ticket, state, stage:'review', attempt:2 }))
  save('running')
  const dir = join(root, '.factory/state/runs/JOB/2')
  mkdirSync(dir, { recursive: true })
  const at = ticket.createdAt
  const events = [
    { stage:'spec', round:0 }, { stage:'build', round:0 }, { stage:'check', round:0 },
    { stage:'review', round:0 }, { stage:'repair', round:1 }, { stage:'review', round:1 }
  ].map(event => ({ ...event, at }))
  const lines = entries => entries.map(entry => JSON.stringify(entry)).join('\n')
  writeFileSync(join(dir, 'events.jsonl'), lines(events))
  const receipt = { ticket:'JOB', attempt:2, round:1, role:'review', state:'answered',
    botName:'SECRET NAME', groupName:'SECRET GROUP', token:'SECRET TOKEN', botId:'SECRET BOT',
    requestId:'SECRET REQUEST', sessionId:'SECRET SESSION', messageId:'SECRET MESSAGE', path:root }
  const history = [
    { ...receipt, role:'build', round:0, state:'posted' },
    { ...receipt, round:0 }, { ...receipt, role:'repair' }
  ]
  const file = join(dir, 'room.jsonl')
  for (const state of ['requesting', 'requested', 'scheduled', 'posted', 'answered']) {
    history.push({ ...receipt, state })
    writeFileSync(file, lines([
      ...history,
      { ...receipt, state:'SECRET' }, { ...receipt, state:'constructor' }, { ...receipt, state:['answered'] },
      { ...receipt, attempt:1 }, { ...receipt, attempt:'2' }, { ...receipt, ticket:'OTHER' },
      { ...receipt, round:'1' }, { ...receipt, role:['review'] }, { ...receipt, role:'check', round:0 },
      { ...receipt, role:'spec', round:null }, { ...receipt, role:'spec', round:-1 },
      { ...receipt, role:'approve' }, { ...receipt, role:'SECRET' }, null
    ]) + '\n{"partial":')
    const body = await (await fetch(api)).text()
    assert.ok(!body.includes('SECRET') && !body.includes(root))
    const { tickets:[job], stats } = JSON.parse(body)
    assert.deepEqual(job.events, events.map((event, i) => {
      const room = [null,'posted',null,'answered','answered',state][i]
      return room ? { ...event, room } : event
    }))
    assert.equal(stats.running, 1)
    assert.equal(job.state, 'running')
    assert.equal(job.review, null)
    assert.equal(job.approval, null)
  }
  save('queued')
  assert.deepEqual((await (await fetch(api)).json()).tickets[0].events, [])
  save('failed')
  rmSync(file)
  const old = join(dir, '../1')
  mkdirSync(old)
  writeFileSync(join(old, 'room.jsonl'), lines(history))
  const readEvents = async () => (await (await fetch(api)).json()).tickets[0].events
  assert.deepEqual(await readEvents(), events)
  symlinkSync(join(old, 'room.jsonl'), file)
  assert.deepEqual(await readEvents(), events)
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

test('factory web defaults to the home registry from any directory and preserves --current', { timeout: 15000 }, async t => {
  const cwd = workspace(t)
  delete process.env.FACTORY_HOME
  const command = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
  assert.match(command('help').stdout, /factory web/)
  assert.equal(command('web', '--port', '65536').status, 2)
  assert.equal(command('web', '--host', '0.0.0.0').status, 2)
  assert.equal(command('web', '--current', '--all').status, 2)
  assert.equal(spawnSync('git', ['init', '-q'], { cwd }).status, 0)
  assert.equal(command('init').status, 0)
  add(cwd, { id: 'A', title: 'First' })
  const other = join(process.env.HOME, 'other')
  mkdirSync(other)
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: other }).status, 0)
  add(other, { id: 'B', title: 'Second' })
  const outside = join(process.env.HOME, 'outside')
  mkdirSync(join(outside, '.factory'), { recursive: true })
  writeFileSync(join(outside, '.factory/local.json'), 'invalid unrelated config')
  const custom = join(process.env.HOME, 'custom')
  for (const [dir, args, ids] of [
    [outside, [], ['A','B']], [cwd, [], ['A','B']], [outside, ['--all'], ['A','B']],
    [cwd, ['--current'], ['A']], [cwd, ['--state-dir', custom], []]
  ]) {
    const child = spawn(process.execPath, [cli, 'web', '--port', '0', ...args], { cwd: dir })
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
    const [output] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')])
    const url = output?.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
    assert.ok(url)
    const board = await (await fetch(url + 'api/board')).json()
    assert.equal(Array.isArray(board.projects), !args.includes('--current'))
    assert.deepEqual(board.tickets.map(t => t.id).sort(), ids)
    const page = await fetch(url)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type'), /text\/html/)
    assert.match(await page.text(), /api\/board/)
    const exit = once(child, 'exit')
    child.kill('SIGINT')
    assert.equal((await exit)[0], 0)
  }
  assert.equal(existsSync(custom), false)
})

test('global board survives removal of the checkout hosting the CLI and reads new tickets', async t => {
  const root = workspace(t)
  const checkout = join(process.env.HOME, 'temporary')
  mkdirSync(checkout)
  for (const name of ['src', 'bin', 'package.json']) {
    cpSync(fileURLToPath(new URL('../' + name, import.meta.url)), join(checkout, name), { recursive: true })
  }
  const child = spawn(process.execPath, ['bin/factory.mjs', 'web', '--port', '0'], { cwd: checkout })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  const [output] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')])
  const url = output?.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
  assert.ok(url)
  rmSync(checkout, { recursive: true })
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0)
  add(root, { id: 'NEW', title: 'After launch' })
  assert.match(await (await fetch(url)).text(), /api\/board/)
  const board = await (await fetch(url + 'api/board')).json()
  assert.deepEqual(board.tickets.map(t => t.id), ['NEW'])
})

test('board exposes the four ticket kinds and defaults missing kind to software', async t => {
  const root = workspace(t)
  const api = await start(t, root) + '/api/board'
  const queue = join(root, '.factory/state/queue')
  enqueue(root, { id: 'LEGACY', title: '旧工单' })
  const { kind: _drop, ...old } = JSON.parse(readFileSync(join(queue, 'LEGACY.json'), 'utf8'))
  writeFileSync(join(queue, 'LEGACY.json'), JSON.stringify(old))
  for (const kind of ['software', 'skill', 'mcp', 'readme']) {
    enqueue(root, { id: 'K-' + kind, title: kind, kind })
  }
  const body = await (await fetch(api)).text()
  const { tickets } = JSON.parse(body)
  const byId = Object.fromEntries(tickets.map(t => [t.id, t.kind]))
  assert.equal(byId.LEGACY, 'software')
  assert.equal(byId['K-software'], 'software')
  assert.equal(byId['K-skill'], 'skill')
  assert.equal(byId['K-mcp'], 'mcp')
  assert.equal(byId['K-readme'], 'readme')
  assert.deepEqual(tickets.map(t => t.kind).sort(), ['mcp', 'readme', 'skill', 'software', 'software'])
})

test('invalid ticket kind rejects the board with 503 and leaks nothing', async t => {
  const root = workspace(t)
  const url = await start(t, root)
  const queue = join(root, '.factory/state/queue')
  enqueue(root, { id: 'OK-1', title: '正常工单' })
  const legacy = () => ({ id: '', title: 't', body: 'b', dependsOn: [], createdAt: new Date().toISOString(),
    state: 'queued', attempt: 0 })
  const bad = [['__proto__', 'BAD-proto'], ['toString', 'BAD-tostring'], ['unknown', 'BAD-unknown'], [7, 'BAD-num']]
  for (const [kind, id] of bad) {
    writeFileSync(join(queue, id + '.json'), JSON.stringify({ ...legacy(), id, kind }))
  }
  const response = await fetch(url + '/api/board')
  assert.equal(response.status, 503)
  const text = await response.text()
  assert.equal(text, 'Board unavailable')
  for (const [kind, id] of bad) {
    assert.ok(!text.includes(String(kind)), id)
    assert.ok(!text.includes(id), id)
  }
})

test('board page labels ticket kinds in Chinese without changing privacy boundaries', async t => {
  const root = workspace(t)
  const url = await start(t, root)
  const html = await (await fetch(url)).text()
  assert.match(html, /const kinds=\{software:'软件',skill:'技能',mcp:'MCP 服务',readme:'说明文档'\}/)
  assert.match(html, /const kindOf=k=>Object\.hasOwn\(kinds,k\)\?k:'software'/)
  assert.match(html, /const kindName=k=>kinds\[kindOf\(k\)\]/)
  assert.match(html, /field\('类型',kindName\(t\.kind\)\)/)
  assert.match(html, /t\.id\+' · '\+kindName\(t\.kind\)/)
  assert.match(html, /requesting:'派单请求中',requested:'已请求',scheduled:'已排程',posted:'已进群',answered:'已回执'/)
  assert.match(html, /t\.state==='running'&&last\?\.stage===t\.stage&&roomName\(last\)/)
  assert.match(html, /群派单 · /)
  assert.match(html, /工单结果以当前状态为准/)
  assert.doesNotMatch(html, /innerHTML/)
  enqueue(root, { id: 'D-1', title: 'SECRET title', kind: 'mcp' })
  const body = await (await fetch(url + '/api/board')).text()
  assert.ok(!body.includes(root))
  assert.equal(JSON.parse(body).tickets[0].kind, 'mcp')
})

test('board shows safe candidate and human decision metadata without granting web approval', async t => {
  const root = workspace(t)
  const api = await start(t, root, { merge: { mode:'manual' } }) + '/api/board'
  const head = 'c'.repeat(40)
  const at = '2026-12-17T09:58:31.000Z'
  for (const [i, state] of ['needs-human', 'merge-queued', 'rejected'].entries()) {
    const ticket = enqueue(root, { id:'M' + i, title:'merge', body:'SECRET', needsHuman: true })
    const decision = i ? {action:i === 1 ? 'approve' : 'reject', at, actor:'SECRET', reason:'SECRET'} : null
    const merge = {mode:'manual', reasons:['manual-mode','SECRET',root,{path:root}], queuedAt:i === 1 ? at : null, decision}
    writeFileSync(join(root, '.factory/state/queue', ticket.id + '.json'), JSON.stringify({
      ...ticket, state, stage:state, attempt:1, head, merge
    }))
  }
  const raw = await (await fetch(api)).text()
  assert.ok(!raw.includes(root) && !raw.includes('SECRET'))
  const board = JSON.parse(raw)
  assert.equal(board.mergeMode, 'manual')
  for (const key of ['needs-human', 'merge-queued', 'rejected']) assert.equal(board.stats[key], 1)
  const [wait, queued, rejected] = board.tickets
  assert.deepEqual(wait.merge, {mode:'manual', reasons:['manual-mode'], head, queuedAt:null, decision:null})
  assert.equal(wait.needsHuman, true)
  assert.deepEqual(queued.merge.decision, {action:'approve',at})
  assert.equal(queued.merge.queuedAt, at)
  assert.deepEqual(rejected.merge.decision, {action:'reject',at})
  assert.equal((await fetch(api, {method:'POST',body:'approve'})).status,405)
  assert.equal((await (await fetch(api)).json()).tickets[0].state,'needs-human')
})

test('PR delivery shows pending states and safe PR numbers without exposing remote URLs or enabling writes', async t => {
  const root = workspace(t)
  const url = await start(t, root, { delivery: { mode: 'pull-request' } })
  const states = ['pr-ready', 'pr-open', 'pr-open', 'merged', 'rejected']
  for (const [index, state] of states.entries()) {
    const id = 'PR-' + index
    const ticket = enqueue(root, { id, title:'PR' })
    const pr = { number: index === 2 ? 'SECRET' : 42, url:'https://SECRET.example/pr/42' }
    writeFileSync(join(root,'.factory/state/queue', id + '.json'), JSON.stringify({
      ...ticket, state, stage: state, attempt: 1, pr
    }))
    const dir = join(root, '.factory/state/runs', id, '1')
    mkdirSync(dir, { recursive:true })
    writeFileSync(join(dir, 'events.jsonl'), JSON.stringify({stage:state, at:ticket.createdAt, pr}))
  }
  const api = url + '/api/board'
  const raw = await (await fetch(api)).text()
  assert.doesNotMatch(raw, /SECRET/)
  const { stats, tickets, deliveryMode } = JSON.parse(raw)
  assert.equal(deliveryMode, 'pull-request')
  assert.deepEqual(tickets.map(t => t.stage), states)
  assert.deepEqual(tickets.map(t => t.events[0].stage), states)
  assert.deepEqual(tickets.map(t => t.prNumber), [null, 42, null, 42, 42])
  assert.equal(stats['pr-ready'], 1)
  assert.equal(stats['pr-open'], 2)
  assert.equal(stats.firstPass, 1)
  assert.equal(stats.merged, 1)
  assert.equal((await fetch(api, { method:'POST', body:'factory pr open PR-0' })).status, 405)
  const html = await (await fetch(url)).text()
  assert.match(html, /factory pr open /)
  assert.match(html, /factory pr sync /)
  assert.match(html, /GitHub 已合并.*同步本地基线/)
})

test('System One advice is bound to ticket evidence and exposes only an allowed status and probability', async t => {
  const root = workspace(t)
  const url = await start(t, root)
  const id = 'S-1', attempt = 1, head = 'a'.repeat(40), snapshot = 'b'.repeat(64)
  const item = enqueue(root, {id, title:'test'})
  const merge = {mode:'manual', snapshot}
  writeFileSync(join(root, '.factory/state/queue', id + '.json'),
    JSON.stringify({...item, state:'needs-human', attempt, head, merge}))
  const directory = join(root, '.factory/state/runs', id, '1')
  mkdirSync(directory, {recursive:true})
  const file = join(directory, 'system-one.json')
  const receipt = {id, attempt, head, snapshot, provider:'systemOne', status:'ok', probability:0.81,
    requestedModel:'SECRET', model:'SECRET', response:'SECRET'}
  async function summary() {
    const raw = await (await fetch(url + '/api/board')).text()
    assert.ok(!raw.includes('SECRET') && !raw.includes(snapshot))
    const ticket = JSON.parse(raw).tickets[0]
    assert.equal(ticket.state, 'needs-human')
    return ticket.systemOne
  }
  assert.equal(await summary(), null)
  for (const probability of [0, 0.81, 1]) {
    writeFileSync(file, JSON.stringify({...receipt, probability}))
    assert.deepEqual(await summary(), {status:'ok', probability})
  }
  writeFileSync(file, JSON.stringify({...receipt, status:'unavailable'}))
  assert.deepEqual(await summary(), {status:'unavailable'})
  for (const change of [{attempt:2}, {id:'S-2'}, {head:'c'.repeat(40)}, {snapshot:'d'.repeat(64)},
    {provider:'SECRET'}, {status:'SECRET'}, {probability:'0.5'}, {probability:-0.1}, {probability:1.1},
    {status:'unavailable', snapshot:null}]) {
    writeFileSync(file, JSON.stringify({...receipt, ...change}))
    assert.equal(await summary(), null)
  }
  writeFileSync(file, '{')
  assert.equal(await summary(), null)
  rmSync(file)
  writeFileSync(join(root, 'other.json'), JSON.stringify(receipt))
  symlinkSync(join(root, 'other.json'), file)
  assert.equal(await summary(), null)
  const current = join(directory, 'approval-advice.json')
  rmSync(file)
  writeFileSync(file, JSON.stringify(receipt))
  writeFileSync(current, JSON.stringify({...receipt, provider:'decisionsApi'}))
  assert.equal(await summary(), null)
  const board = await (await fetch(url + '/api/board')).json()
  assert.deepEqual(board.tickets[0].approvalAdvice, {provider:'decisionsApi',status:'ok',probability:0.81})
  writeFileSync(current, JSON.stringify({...receipt, provider:'__proto__'}))
  assert.equal(await summary(), null)
  assert.equal((await (await fetch(url + '/api/board')).json()).tickets[0].approvalAdvice, null)
  writeFileSync(current, '{')
  assert.equal(await summary(), null)
  const html = await (await fetch(url)).text()
  assert.match(html, /System One 建议/)
  assert.match(html, /仅供人工参考/)
})

test('auto-merge shows only known codes for pr-open without marking a remote result locally merged', async t => {
  const root = workspace(t)
  const url = await start(t, root)
  const allowed = ['merged', 'waiting', 'blocked', 'unavailable']
  for (const [i, autoMerge] of [...allowed, 'SECRET', {status:'SECRET'}, 'merged'].entries()) {
    const id = 'A-' + i
    const item = enqueue(root, {id, title:'test'})
    const state = i === 6 ? 'pr-ready' : 'pr-open'
    writeFileSync(join(root, '.factory/state/queue', id + '.json'),
      JSON.stringify({...item, state, attempt:1, autoMerge}))
  }
  const raw = await (await fetch(url + '/api/board')).text()
  assert.doesNotMatch(raw, /SECRET/)
  const {stats,tickets} = JSON.parse(raw)
  assert.deepEqual(tickets.map(t => t.autoMerge), [...allowed, null, null, null])
  assert.equal(stats['pr-open'], 6)
  assert.equal(stats.merged, 0)
  const html = await (await fetch(url)).text()
  assert.match(html, /远端已合并，待本地同步/)
  assert.match(html, /factory pr sync /)
})

test('room receipts distinguish planning and development within the same role and round', async t => {
  const root = workspace(t)
  const api = await start(t, root) + '/api/board'
  const ticket = enqueue(root, { id:'PLAN', title:'计划' })
  const dir = join(root,'.factory/state/runs/PLAN/1')
  mkdirSync(dir, {recursive:true})
  writeFileSync(join(root,'.factory/state/queue/PLAN.json'), JSON.stringify({...ticket,state:'running',attempt:1}))
  const turns = [
    ['spec',0,'spec','posted'], ['clarify',0,'spec','answered'],
    ['spec-check',0,'review','scheduled'], ['spec-fix',1,'repair','requesting'],
    ['spec-check',1,'review','posted'], ['build',0,'build','answered'],
    ['review',0,'review','posted'], ['repair',1,'repair','requested'], ['review',1,'review','answered']
  ]
  const events = turns.map(([stage,round]) => ({stage,round,at:ticket.createdAt}))
  const receipt = {ticket:'PLAN',attempt:1,round:0,state:'requested',questionId:'SECRET'}
  const progress = turns.map(([stage,round,role,state],i) => ({
    ...receipt, role, round, state, phase:i < 5 ? stage : undefined
  }))
  const lines = entries => entries.map(entry => JSON.stringify(entry)).join('\n')
  writeFileSync(join(dir,'events.jsonl'), lines(events))
  writeFileSync(join(dir,'room.jsonl'), lines([
    ...progress,
    {...receipt,role:'review',phase:'clarify'}, {...receipt,role:'spec',phase:'spec-check'},
    {...receipt,role:'review',phase:'spec-fix',round:1}, {...receipt,role:'repair',phase:'spec'},
    {...receipt,role:'spec',phase:null}, {...receipt,role:'spec',phase:['clarify']},
    {...receipt,role:'review',phase:'review'}, {...receipt,role:'review',phase:'SECRET'}
  ]))
  const raw = await (await fetch(api)).text()
  assert.doesNotMatch(raw,/SECRET/)
  const { tickets:[job], stats } = JSON.parse(raw)
  assert.deepEqual(job.events, events.map((event,i) => ({...event, room:turns[i][3]})))
  assert.equal(stats.reviews,2)
  assert.equal(stats.repairs,1)
})

test('waiting tickets point to the terminal before merge and keep all clarification data private', async t => {
  const root = workspace(t)
  const url = await start(t,root)
  const ticket = enqueue(root,{id:'ASK',title:'待补充'})
  const dir = join(root,'.factory/state/runs/ASK/2')
  mkdirSync(dir,{recursive:true})
  const state = 'needs-clarification'
  const pending = {question:'SECRET',questionId:'SECRET',options:['SECRET']}
  const planning = {pending,answers:[{answer:'SECRET'}],draft:'SECRET',spec:'SECRET'}
  writeFileSync(join(root,'.factory/state/queue/ASK.json'), JSON.stringify({...ticket,state,stage:state,attempt:2,planning}))
  const events = [{stage:'clarify',round:1},{stage:state,...pending}]
  writeFileSync(join(dir,'events.jsonl'),events.map(event => JSON.stringify({...event,at:ticket.createdAt})).join('\n'))
  const raw = await (await fetch(url+'/api/board')).text()
  assert.doesNotMatch(raw,/SECRET|questionId|planning|answers/)
  const { tickets:[job], stats } = JSON.parse(raw)
  assert.equal(stats[state],1)
  assert.equal(job.merge,null)
  assert.equal(job.stage,state)
  assert.equal(job.round,0)
  assert.equal(job.events[0].round,1)
  const html = await (await fetch(url)).text()
  const detail = html.slice(html.indexOf('function detail(t)'), html.indexOf('if(t.merge)'))
  assert.ok(detail.includes('factory spec answer '))
  assert.match(detail,/t\.state==='needs-clarification'[\s\S]*'factory spec show '\+t\.id/)
})

test('all-project board isolates duplicate ids, includes detached projects and aggregates both windows', async t => {
  const root = workspace(t)
  const url = await start(t, root, { team: 'SECRET' }, true)
  const api = url + '/api/board'
  enqueue(root, { id: 'LEGACY', title: 'SECRET' })
  const empty = await (await fetch(api)).json()
  assert.deepEqual(empty.projects, [])
  assert.equal(empty.stats.total, 0)
  assert.equal(existsSync(process.env.FACTORY_HOME), false)

  const ago = hours => new Date(Date.now() - hours * 3600000).toISOString()
  const records = []
  for (const [index, name] of ['alpha', 'beta'].entries()) {
    const path = join(root, name, 'demo')
    mkdirSync(path, { recursive: true })
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: path }).status, 0)
    const ticket = add(path, { id: 'T-1', title: name + ' SF_' + 'a'.repeat(32) + ' ' + path + ' SECRET', body: 'SECRET' })
    const store = storage(path)
    assert.equal(store.provider, 'sqlite')
    records.push({ store, path })
    const event = { stage: 'repair', at: ago(2), text: 'SECRET' }
    saveTicket(store, { ...ticket, attempt: 1, state: 'failed' }, false, event)
    saveTicket(store, { ...ticket, attempt: 2, state: index ? 'merged' : 'held' }, false,
      { ...event, stage: 'review', round: 0 })
    const run = join(store.dir, 'runs/T-1/1')
    mkdirSync(run, { recursive: true })
    const mirror = join(store.dir, 'runs/T-1/2')
    mkdirSync(mirror)
    writeFileSync(join(mirror, 'events.jsonl'), JSON.stringify(event))
    const metric = { stage: 'build', ok: index === 0, durationMs: index ? 999 : 10,
      at: ago(1), usage: { inputTokens: index, raw: 'SECRET' } }
    const rows = index ? [metric] : [...Array(19).fill(metric), { ...metric, at: ago(55) }]
    writeFileSync(join(run, 'metrics.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'))
    const receipt = { ticket: 'ROOM-1', role: 'review', attempt: 1, round: 0,
      state: index ? 'answered' : 'posted', at: ago(index ? 1 : 55),
      token: 'SF_' + 'a'.repeat(32), sessionId: 'SECRET', text: 'SECRET' }
    writeFileSync(join(run, 'room.jsonl'), JSON.stringify(receipt))
    importActivity(store, run)
  }
  const [a,b] = records
  rmSync(b.path, { recursive: true, force: true })
  const response = await fetch(api)
  const raw = await response.text()
  assert.equal(response.status, 200, raw)
  assert.doesNotMatch(raw, /SECRET|SF_aaaa|sessionId|activity.jsonl|\.factory/)
  for (const value of [root, process.env.HOME, a.store.id, b.store.id]) assert.ok(!raw.includes(value))
  const { projects, tickets, stats, metrics, roomActivity, roomStats } = JSON.parse(raw)
  assert.equal(projects.length, 2)
  assert.ok(projects.every(p => p.name === 'demo' && p.id.length >= 8 && p.id.length < a.store.id.length))
  assert.equal(new Set(projects.map(p => p.id)).size, 2)
  assert.deepEqual(tickets.map(t => t.id), ['T-1','T-1'])
  assert.equal(new Set(tickets.map(t => t.projectId)).size, 2)
  assert.equal(stats.total, 2)
  assert.equal(stats.merged, 1)
  assert.equal(stats.held, 1)
  assert.equal(stats.reviews, 2)
  assert.equal(stats.repairs, 0)
  assert.equal(stats.firstPass, 1)
  assert.equal(metrics.current.stages.build.samples, 20)
  assert.equal(metrics.current.stages.build.p95Ms, 10)
  assert.equal(metrics.current.stages.build.failures, 1)
  assert.equal(metrics.previous.stages.build.samples, 1)
  assert.equal(metrics.previous.to, roomStats.current.from)
  assert.deepEqual(roomActivity.map(r => r.state), ['answered', 'unknown'])
  assert.equal(roomStats.current.answered, 1)
  assert.equal(roomStats.previous.unknown, 1)

  const id = tickets.find(t => t.state === 'merged').projectId
  const filtered = await (await fetch(api + '?project=' + id)).json()
  assert.equal(filtered.stats.total, 1)
  assert.deepEqual(filtered.projects, projects)
  assert.ok(filtered.tickets[0].title.startsWith('beta'))
  assert.equal(filtered.metrics.current.stages.build.p95Ms, 999)
  assert.deepEqual(filtered.metrics.previous.stages, {})
  assert.equal(filtered.roomActivity.length, 1)
  assert.equal(filtered.roomActivity[0].projectId, id)
  assert.equal(existsSync(b.path), false)
  for (const bad of ['..%2Falpha', a.store.id, id + '&project=' + id]) {
    assert.equal((await fetch(api + '?project=' + bad)).status, 404)
  }
  const single = await start(t, a.path)
  assert.equal((await fetch(single + '/api/board?project=' + id)).status, 404)
  const local = await (await fetch(single + '/api/board')).json()
  assert.equal(local.projects, undefined)
  assert.equal(local.stats.total, 1)
  assert.equal(local.metrics.current.stages.build.samples, 19)
  assert.equal(local.roomStats.previous.unknown, 1)
  const page = await (await fetch(url)).text()
  assert.match(page, /选择项目/)
  assert.match(page, /原生群派单/)
  assert.match(page, /近 48 小时与上 48 小时/)
  assert.doesNotThrow(() => new Function(page.split('<script>')[1].split('</script>')[0]))
})

test('current board counts one run per tracker and keeps unrelated drafts, failures and history', async t=>{
  const root=workspace(t)
  const api=await start(t,root,{},true)+'/api/board'
  const dir=join(root,'same')
  mkdirSync(dir)
  assert.equal(spawnSync('git',['init','-q'],{cwd:dir}).status,0)
  const key='gh:org/repo#18'
  const issue={provider:'gh',number:18,url:'https://github.com/org/repo/issues/18'}
  for(const [id,state,external] of [['PLAN','planned'],['OLD','held',key],['ERR','failed',key],['NOW','candidate',key],['OTHER','failed','gh:org/other#18'],['LOCAL','held']]){
    const ticket=add(dir,{id,title:id})
    saveTicket(storage(dir),{...ticket,state,attempt:1,createdAt:id==='NOW'?'2030-01-01T00:00:00Z':'2020-01-01T00:00:00Z',
      ...(external?{external:{key:external}}:{}),...(id==='PLAN'?{issue}:{})})
  }
  const data=await (await fetch(api)).json()
  assert.equal(data.stats.total,6)
  assert.equal(data.currentStats.total,3)
  assert.equal(data.historyStats.total,3)
  assert.equal(data.currentStats.held,1)
  assert.equal(data.currentStats.failed,1)
  assert.equal(data.tickets.find(t=>t.id==='NOW').issueNumber,18)
  assert.equal(data.tickets.find(t=>t.id==='PLAN').history.by,'NOW')
  assert.doesNotMatch(JSON.stringify(data),/gh:org/)
})
