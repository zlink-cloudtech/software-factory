import assert from 'node:assert/strict'
import { exampleSpec } from './spec-examples.mjs'

// Answer only the specification phases. Code review and repair share these roles.
export function specReply({phase, role, ticket, spec}) {
  switch (phase) {
    case 'spec':
    case 'clarify': {
      assert.ok(['product','technical'].includes(ticket.entry))
      assert.equal(role, ticket.entry === 'product' ? 'spec' : 'tech')
      if (phase === 'spec') {
        const {tasks, ...draft} = exampleSpec(ticket.type)
        return {text:JSON.stringify(draft)}
      }
      const draft = JSON.parse(spec)
      assert.ok(!Object.hasOwn(draft,'tasks'))
      return {text:JSON.stringify({spec:draft})}
    }
    case 'tech': {
      assert.equal(role, 'tech')
      assert.ok(!Object.hasOwn(JSON.parse(spec),'tasks'))
      return {text:JSON.stringify({tasks:exampleSpec(ticket.type).tasks})}
    }
    case 'spec-fix':
      assert.equal(role, 'repair')
      return {text:JSON.stringify(exampleSpec(ticket.type))}
    case 'spec-check': {
      assert.equal(role, 'review')
      const {acceptance, tasks} = JSON.parse(spec)
      assert.ok(tasks.length)
      const coverage = acceptance.map(({id, expected}) => ({id, evidence:expected}))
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
