import test from 'node:test'
import assert from 'node:assert/strict'
import { TICKET_STATES } from '../src/contract.mjs'
import { actionOf, duration, matching, number, overview, percent, recentTime, stageSummary, states,
  time, timestamp } from '../src/web/model.mjs'

test('overview, attention shortcuts and history use the same ticket set', () => {
  assert.deepEqual(Object.keys(states).sort(), [...TICKET_STATES].sort())
  const tickets = [
    { state: 'held', id: 'OLD', history: { reason: 'superseded', by: 'NEW' } },
    { state: 'failed', id: 'ERR' }, { state: 'needs-human', id: 'REVIEW' },
    { state: 'needs-clarification', id: 'ASK' }, { state: 'pr-ready', id: 'PR' },
    { state: 'pr-open', id: 'OPEN', autoMerge: 'waiting' },
    { state: 'pr-open', id: 'SYNC', autoMerge: 'merged' }, { state: 'running', id: 'NEW' }
  ]
  const stats = { total: 8, running: 1, queued: 0, 'merge-queued': 0 }
  const currentStats = { ...stats, total: 7 }
  const view = overview({ tickets, stats, currentStats, knowledge: [] })
  assert.equal(view.stats.total, view.current.length)
  assert.equal(view.title, '工厂运行中')
  assert.deepEqual(view.attention, matching(tickets, { state: 'attention' }))
  assert.deepEqual(view.attention.map(actionOf), ['failed','needs-human','needs-clarification','pr-ready','sync'])
  assert.deepEqual(matching(tickets, { state: 'pr-open' }).map(t => t.id), ['OPEN', 'SYNC'])
  assert.deepEqual(matching(tickets, { state: 'sync' }).map(t => t.id), ['SYNC'])
  assert.deepEqual(matching(tickets, { state: 'held', history: true }).map(t => t.id), ['OLD'])
  assert.deepEqual(matching(tickets, { state: 'attention', history: true }), [])
})

test('idle, pending, running and missing knowledge are independent of server connectivity', () => {
  const stats = { total: 0, running: 0, queued: 0, 'merge-queued': 0 }
  const view = (fields, tickets = [], knowledge = []) => overview({ stats: { ...stats, ...fields }, tickets, knowledge })
  assert.equal(view({}).title, '工厂待机中')
  assert.equal(view({ queued: 3 }).title, '等待执行')
  assert.equal(view({ 'merge-queued': 1 }).title, '等待执行')
  assert.equal(view({}, [{ state: 'held' }]).title, '等待处理')
  assert.equal(view({}, [], [{ required: true, available: false }]).missing, true)
  assert.equal(view({}, [], [{ required: false, available: false }]).missing, false)
  assert.equal(view({ running: 1, queued: 2 }).text, '1 张工单执行中，2 张等待执行')
})

test('PRs that need verification are distinct from pending checks and confirmed merges', () => {
  const tickets = ['waiting', 'merged', 'blocked', 'unavailable', undefined]
    .map(autoMerge => ({ id: 'PR', state: 'pr-open', autoMerge }))
  assert.deepEqual(matching(tickets, { state: 'pr-check' }), tickets.slice(2, 4))
  assert.deepEqual(matching(tickets, { state: 'attention' }), tickets.slice(1, 4))
  assert.deepEqual(matching(tickets, { state: 'pr-open' }), tickets)
  assert.equal(actionOf({ ...tickets[2], history: { reason: 'delivered' } }), undefined)
})

test('ticket filters compose across kinds, identifiers, titles and update order', () => {
  const rows = [
    { id: 'ZZ', kind: 'skill', state: 'running', title: 'Query 订单', issueNumber: 42, updatedAt:'2026-03-10' },
    { id: 'App-2', kind: 'mcp', state: 'merged', title: '订单日志', prNumber: 66, updatedAt:'2026-04-11' }
  ]
  const search = (query, filters) => matching(rows, { search: query, ...filters }).map(t => t.id)
  assert.deepEqual(search('订单'), ['App-2', 'ZZ'])
  assert.deepEqual(search('订单', { sort: 'oldest' }), ['ZZ', 'App-2'])
  assert.deepEqual(search(' query ', { state: 'running', kind: 'skill' }), ['ZZ'])
  assert.deepEqual(search('APP-2'), ['App-2'])
  assert.deepEqual(search('#42'), ['ZZ'])
  assert.deepEqual(search('pr #66'), ['App-2'])
  assert.deepEqual(search('订单', { kind: 'mcp', state: 'running' }), [])
})

test('stage totals weight individual samples, preserving zero and missing data', () => {
  const a = { samples: 1, failures: 1, durationMs: 0 }
  const b = { samples: 9, failures: 0, durationMs: 132 }
  assert.deepEqual(stageSummary({ stages: { a, b } }), { samples:10, failures:1, success:.9, durationMs:132 })
  assert.equal(duration(stageSummary({ stages: { a } }).durationMs), '0 毫秒')
  assert.equal(percent(stageSummary({ stages: { a } }).success), '0%')
  const empty = stageSummary({ stages: {} })
  assert.equal(percent(empty.success), '—')
  assert.equal(duration(empty.durationMs), '—')
  assert.equal(number(null), '—')
  assert.equal(number(0), '0')
})

test('recent rows switch to dates at local midnight', () => {
  const now = new Date(2026, 5, 21, 9, 0).toISOString()
  const today = new Date(2026, 5, 21, 0, 5).toISOString()
  const yesterday = new Date(2026, 5, 20, 23, 58).toISOString()
  assert.equal(recentTime(today, now), time(today).slice(0, 5))
  assert.equal(recentTime(yesterday, now), timestamp(yesterday).split(' ')[0])
  assert.equal(recentTime(null, now), '—')
})
