import assert from 'node:assert/strict'
import { exampleSpec } from './spec-examples.mjs'

// Answer only the specification phases. Code review and repair share these roles.
export function specReply({phase, role, ticket, spec}) {
  switch (phase) {
    case 'spec':
    case 'spec-fix':
      assert.equal(role, phase === 'spec' ? 'spec' : 'repair')
      return {text:JSON.stringify(exampleSpec(ticket.type))}
    case 'clarify':
      assert.equal(role, 'spec')
      return {text:JSON.stringify({spec:JSON.parse(spec)})}
    case 'spec-check': {
      assert.equal(role, 'review')
      const coverage = JSON.parse(spec).acceptance.map(({id, expected}) => ({id, evidence:expected}))
      return {text:JSON.stringify({coverage, findings:[]})}
    }
  }
}

export function commandSpecReply(prompt) {
  const marker = /^FACTORY_SPEC_PHASE=(\S+) TYPE=(\S+)/.exec(prompt)
  if (!marker) return
  assert.equal(process.env.FACTORY_PERMISSION, 'read-only')
  const task = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"ticket":')))
  assert.equal(marker[2], task.ticket.type)
  return specReply({...task, phase:marker[1], role:process.env.FACTORY_ROLE})
}
