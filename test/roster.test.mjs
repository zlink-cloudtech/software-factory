import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { botMap, orcaTeam } from '../src/contract.mjs'
import { build, targets } from '../src/build.mjs'
import { argvFor } from '../src/adapters/runners.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const instance = Object.freeze({ name:'网关团队 Alpha', prefix:'Alpha' })
const template = { bots:{ build:'Historical Builder', repair:'Historical Builder' } }

test('Orca names and prefixes normalize independently and accept Chinese and spaces', () => {
  assert.deepEqual(orcaTeam(), { name:'Factory', prefix:'Factory' })
  assert.deepEqual(orcaTeam({name:'  网关 团队  '}), { name:'网关 团队', prefix:'网关 团队' })
  assert.deepEqual(orcaTeam({prefix:'A B'}), { name:'A B', prefix:'A B' })
  assert.deepEqual(orcaTeam(instance), instance)
  for (const bad of ['', null, 10, ' ', 'line\nbreak', '\tname', 'bad\u2028name',
    'x\u0000', 'x\u202e', 'x/y', 'C:\\folder', '.', '..', 'x'.repeat(129)]) {
    for (const key of ['name', 'prefix']) assert.throws(() => orcaTeam({ ...instance, [key]:bad }), /Orca/)
  }
  for (const bad of [null, 'Alpha', [], {prfix:'bad'}]) assert.throws(() => orcaTeam(bad), /Orca/)
})

test('an instance always creates a distinct six-role roster and rejects conflicting bindings', () => {
  assert.deepEqual(botMap(template, undefined, instance), {
    coordinator:'Alpha Coordinator', spec:'Alpha Planner', build:'Alpha Builder',
    review:'Alpha Inspector', repair:'Alpha Fixer', approve:'Alpha Approver'
  })
  assert.equal(botMap(template).build, 'Historical Builder')
  assert.equal(botMap(template, { build:'Legacy' }).build,'Legacy')
  for (const overrides of [{}, { spec:'Legacy' }]) {
    assert.throws(() => botMap(template, overrides, instance), /orcaTeam.*orcaBots/)
  }
})

test('Orca runner resolves the instance rather than the template bindings', t => {
  const previous = process.env.ORCA_TERMINAL_HANDLE
  t.after(() => {
    if (previous === undefined) delete process.env.ORCA_TERMINAL_HANDLE
    else process.env.ORCA_TERMINAL_HANDLE = previous
  })
  process.env.ORCA_TERMINAL_HANDLE = 'fixture'
  const config = { runner:'orca', orcaTeam:instance }
  assert.equal(argvFor(source,config,template,'build','workspace-write').at(-1),'Alpha Builder')
  assert.throws(() => argvFor(source,{...config,orcaBots:{}},template,'spec','read-only'), /orcaTeam.*orcaBots/)
})

test('instance metadata is confined to Orca outputs and does not modify the template', t => {
  const temp = mkdtempSync(join(tmpdir(), 'factory-roster-'))
  t.after(() => rmSync(temp,{recursive:true,force:true}))
  const defaults = build(source,join(temp,'baseline'))
  const scoped = build(source,join(temp,'scoped'),'standard',{orcaTeam:instance})
  const read = (target,name) => readFileSync(join(target.dir,name),'utf8')
  for (const target of ['codex','dsh']) {
    assert.equal(read(scoped[target],'manifest.json'), read(defaults[target],'manifest.json'))
    assert.ok(!Object.hasOwn(JSON.parse(read(scoped[target],'workflow.json')), 'orcaTeam'))
  }
  const workflow = JSON.parse(read(scoped.orca,'workflow.json'))
  assert.equal(workflow.team,'standard')
  assert.deepEqual(workflow.orcaTeam,instance)
  assert.deepEqual(workflow.bots,botMap({},undefined,instance))
  assert.equal(read(scoped.orca,'teams/standard.json'),read(defaults.orca,'teams/standard.json'))
  const panel = read(scoped.orca,'panel/index.html')
  assert.ok(panel.includes(instance.name))
  for (const bot of Object.values(workflow.bots)) assert.ok(panel.includes(bot))
  assert.throws(() => build(source,join(temp,'bad'),'standard',{orcaTeam:{name:'bad/name'}}), /Orca/)
  build(source,join(temp,'codex-only'),'standard',{targets:{codex:targets.codex},orcaTeam:{name:'bad/name'}})
})
