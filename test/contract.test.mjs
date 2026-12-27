import test from 'node:test'
import assert from 'node:assert/strict'
import { ROLES, WORKFLOW, botMap, permissionFor } from '../src/contract.mjs'

test('the workflow distinguishes agent handoffs from engine stages and manual actions', () => {
  assert.deepEqual(ROLES, ['spec', 'tech', 'build', 'review', 'repair', 'approve'])
  assert.deepEqual(WORKFLOW.filter(step => step.role !== null).map(step => step.role), ['spec', 'spec', 'tech', 'review', 'repair', 'build', 'review', 'repair'])
  assert.deepEqual(WORKFLOW.map(step => step.id), [
    'queued', 'start', 'spec', 'clarify', 'needs-clarification', 'tech', 'spec-check', 'spec-fix', 'spec-gate', 'issue', 'build', 'check', 'review', 'repair', 'policy', 'needs-human', 'rejected', 'merge-queued', 'integrate',
    'integration-check', 'fast-forward', 'pr-ready', 'pr-open', 'merged', 'held', 'failed', 'retro'
  ])
  for (const step of WORKFLOW) {
    assert.ok(step.output.trim() && step.next.trim())
    assert.ok(Object.isFrozen(step))
  }
  const stages = Object.fromEntries(WORKFLOW.map(step => [step.id, step]))
  assert.match(stages.check.next, /repair.*held/)
  assert.match(stages.review.next, /仅供参考.*policy/)
  assert.equal(stages.approve, undefined)
  assert.match(stages.repair.next, /check/)
  assert.match(stages.policy.next, /needs-human.*merge-queued/)
  assert.match(stages['needs-human'].next, /人工批准.*merge-queued.*人工拒绝.*rejected/)
  assert.match(stages['merge-queued'].next, /integrate/)
  assert.match(stages['integration-check'].next, /local.*fast-forward.*pull-request.*pr-ready.*held/)
  assert.match(stages['pr-ready'].next, /操作员.*factory pr open <ID>.*pr-open.*merge-queued/)
  assert.match(stages['pr-open'].next, /GitHub 合并.*基线同步.*操作员.*factory pr sync <ID>.*merged.*rejected/)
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
    coordinator: 'Factory Coordinator', spec: 'Factory Planner', tech: 'Factory Tech Planner', build: 'Factory Builder',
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
