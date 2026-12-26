import test from 'node:test'
import assert from 'node:assert/strict'
import { ROLES, WORKFLOW, botMap, permissionFor } from '../src/contract.mjs'

test('the workflow distinguishes agent handoffs from engine stages and manual actions', () => {
  assert.deepEqual(ROLES, ['spec', 'build', 'review', 'repair', 'approve'])
  assert.deepEqual(WORKFLOW.filter(step => step.role !== null).map(step => step.role), ROLES)
  assert.deepEqual(WORKFLOW.map(step => step.id), [
    'queued', 'start', 'spec', 'build', 'check', 'review', 'repair', 'approve', 'integrate',
    'integration-check', 'fast-forward', 'merged', 'held', 'failed', 'retro'
  ])
  for (const step of WORKFLOW) {
    assert.ok(step.output.trim() && step.next.trim())
    assert.ok(Object.isFrozen(step))
  }
  const stages = Object.fromEntries(WORKFLOW.map(step => [step.id, step]))
  for (const id of ['check', 'review']) assert.match(stages[id].next, /repair.*held/)
  assert.match(stages.repair.next, /check/)
  assert.match(stages.approve.next, /MERGE.*integrate.*HOLD.*held/)
  assert.match(stages['integration-check'].next, /fast-forward.*held/)
  assert.match(stages.held.next, /retry/)
  assert.match(stages.retro.next, /人工/)
})

test('write permissions are opt-in and limited to implementation and fixes', () => {
  for (const role of [...ROLES, 'coordinator', 'check', 'unknown', undefined]) {
    assert.equal(permissionFor(role), ['build', 'repair'].includes(role) ? 'workspace-write' : 'read-only')
  }
})

test('bot bindings are portable, independently overridden per role, and may share a name', () => {
  const expected = {
    coordinator: 'Factory Coordinator', spec: 'Factory Planner', build: 'Factory Builder',
    review: 'Factory Inspector', repair: 'Factory Fixer', approve: 'Factory Approver'
  }
  const team = { bots: { spec: '团队规划', build: '开发', repair: '开发' } }
  const mapping = botMap(team, { spec: '  项目规划  ' })
  assert.deepEqual(mapping, { ...expected, spec: '项目规划', build: '开发', repair: '开发' })
  assert.equal(team.bots.spec, '团队规划')
  mapping.review = 'changed'
  assert.deepEqual(botMap({}), expected)
})

test('reject invalid maps and ambiguous bot keys at each layer, even when overridden', () => {
  const inputs = [null, [], 'bot', 42, { typo: 'John' }, JSON.parse('{"__proto__":"bot"}'),
    ...['', ' ', '../other', 'branch\\name', '..', 'bot:person', 'line\nbreak', 'x\x00',
      'x'.repeat(129), 0, null].map(spec => ({ spec }))]
  for (const map of inputs) {
    assert.throws(() => botMap({}, map), /Orca/)
    assert.throws(() => botMap({ bots: map }, { spec: 'valid' }), /Orca/)
  }
})
