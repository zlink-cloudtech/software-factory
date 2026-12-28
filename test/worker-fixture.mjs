import assert from 'node:assert/strict'
import { exampleSpec } from './spec-examples.mjs'

// Answer only the specification phases. Code review and repair share these roles.
export function specReply({phase, role, ticket, spec}) {
  switch (phase) {
    case 'spec':
    case 'clarify': {
      assert.ok(['product','technical'].includes(ticket.entry))
      assert.equal(role, ticket.entry === 'product' ? 'spec' : 'tech')
      if (phase === 'spec') return {text:JSON.stringify(exampleSpec(ticket.type))}
      const draft = JSON.parse(spec)
      assert.ok(!Object.hasOwn(draft,'tasks'))
      return {text:JSON.stringify({spec:draft})}
    }
    case 'tech': {
      assert.equal(role, 'tech')
      assert.ok(!Object.hasOwn(JSON.parse(spec),'tasks'))
      return {text:JSON.stringify(technicalPlan(ticket.type, JSON.parse(spec)))}
    }
    case 'spec-fix':
      assert.equal(role, 'repair')
      return {text:JSON.stringify(exampleSpec(ticket.type))}
    case 'spec-check': {
      assert.equal(role, 'review')
      return {text:JSON.stringify(reviewOf(JSON.parse(spec)))}
    }
  }
}

// Collect the acceptance rows of the Product Spec, wherever they sit.
export function acceptanceRows(spec) {
  if (Array.isArray(spec.scenarios)) {
    const rows = []
    for (const scenario of spec.scenarios) rows.push(...(scenario.acceptance ?? []))
    return [...rows, ...(spec.journey ?? [])]
  }
  return spec.acceptance ?? []
}

export function reviewOf(spec) {
  const coverage = acceptanceRows(spec).map(({id, expected}) => ({id, evidence:expected}))
  return {coverage, findings:[]}
}

// A Technical Plan that passes the deterministic gate: every acceptance row is
// covered and every feature reference is valid.
export function technicalPlan(type, spec) {
  const acceptance = acceptanceRows(spec).map(row => row.id)
  const features = Array.isArray(spec.features) ? spec.features.map(row => row.id) : []
  const tasks = acceptance.map((id, index) => ({
    id: 'T' + (index + 1), title: '实现 ' + id, goal: '让 ' + id + ' 可验证',
    dependsOn: index ? ['T' + index] : [],
    verify: ['npm test'],
    acceptance: [id],
    features: features.length ? [features[index % features.length]] : []
  }))
  return {version:'1', summary:'实现需求并覆盖全部验收', tasks}
}

export function commandSpecReply(prompt) {
  const marker = /^FACTORY_SPEC_PHASE=(\S+) TYPE=(\S+)/.exec(prompt)
  if (!marker) return
  assert.equal(process.env.FACTORY_PERMISSION, 'read-only')
  const task = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"ticket":')))
  assert.equal(marker[2], task.ticket.type)
  return specReply({...task, phase:marker[1], role:process.env.FACTORY_ROLE})
}
