import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureGroup } from '../src/adapters/orca-groups.mjs'
import { botMap } from '../src/contract.mjs'

const name = "Alice's Factory Team"
const bots = Object.entries(botMap()).map(([role, name]) => ({ role, name, id:'id-' + role }))
const members = bots.map(({id}) => ({botId:id}))

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-groups-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const database = join(dir, 'orchestration.db')
  const lockPath = join(dir, 'desktop.lock')
  const sql = query => execFileSync('sqlite3', ['-init','/dev/null',database,query])
  sql('CREATE TABLE bot_groups(id TEXT PRIMARY KEY, record TEXT NOT NULL)')
  const insert = (id, changes = {}) => {
    const record = JSON.stringify({ id, name, members, remoteMembers:[], ...changes }).replaceAll("'", "''")
    sql("INSERT INTO bot_groups VALUES ('" + id + "', '" + record + "')")
  }
  const run = (create, extra) => ensureGroup({ name, bots, create, ...extra }, {
    database, lockPath, attempts:2, intervalMs:1
  })
  return { insert, run, database, lockPath }
}

test('same desktop serializes creation, reads back seven IDs and reuses the group in any order', t => {
  const { insert, run, lockPath } = fixture(t)
  insert('old',{name:'Legacy Team',members:[]})
  let count = 0
  function create(request) {
    count++
    assert.deepEqual(request, {name,bots})
    assert.throws(() => run(create), /独占/)
    insert('new', {members:members.toReversed()})
  }
  assert.deepEqual(run(create,{dryRun:true}), {name,status:'missing'})
  assert.deepEqual(run(create), {name,status:'created',id:'new'})
  assert.equal(existsSync(lockPath), false)
  assert.deepEqual(run(create), {name,status:'ready',id:'new'})
  assert.equal(count, 1)
})

test('missing or unreadable store and incomplete roster cannot cause a new group', t => {
  const { database, run } = fixture(t)
  const unexpected = () => assert.fail('unexpected creation')
  assert.throws(() => run(unexpected,{bots:bots.slice(1)}), /各岗位独立/)
  assert.throws(() => run(unexpected,{bots:bots.map(()=>bots[0])}), /各岗位独立/)
  const missingTech = bots.map(bot => bot.role === 'tech' ? {...bot,role:'spec'} : bot)
  assert.throws(() => run(unexpected,{bots:missingTech}), /各岗位独立/)
  rmSync(database)
  assert.throws(() => run(unexpected), /只读核实/)
  assert.equal(existsSync(database),false)
  writeFileSync(database,'not a database')
  assert.throws(() => run(unexpected,{dryRun:true}), /只读核实/)
})

test('same-name conflicts never change memberships or trigger creation', t => {
  for (const changes of [
    {members:members.slice(1)}, {members:[...members,{botId:'extra'}]},
    {members:[...members.slice(1), members[1]]},
    {members:[...members.slice(1), {botId:'different'}]},
    {remoteMembers:[{botId:'remote'}]}, {remoteMembers:{}}
  ]) {
    const { run, insert } = fixture(t)
    insert('old', changes)
    assert.throws(() => run(() => assert.fail()), /成员与绑定的岗位/)
  }
  const { run, insert } = fixture(t)
  insert('one', {name:name.toUpperCase()})
  assert.throws(() => run(() => assert.fail()), /群名冲突/)
  insert('two')
  assert.throws(() => run(() => assert.fail()), /群名冲突/)
})

test('uncertain UI result stops after one attempt and a subsequent read can reconcile it', t => {
  const { run, insert, lockPath } = fixture(t)
  let count = 0
  assert.throws(() => run(() => { count++ }), /尚未确认/)
  assert.equal(count,1)
  assert.equal(existsSync(lockPath),false)
  assert.throws(() => run(() => { throw Error('锁屏') }), /锁屏/)
  assert.equal(existsSync(lockPath),false)
  insert('late')
  assert.deepEqual(run(() => assert.fail()), {name,status:'ready',id:'late'})
})

test('UI submission alone is insufficient when the group has a different roster', t => {
  const { run, insert, lockPath } = fixture(t)
  assert.throws(() => run(() => insert('bad',{members:[]})), /成员与绑定的岗位/)
  assert.equal(existsSync(lockPath), false)
})

test('a unique owner-named group with the same seven local IDs is reused without opening the UI', t => {
  const { run, insert, lockPath } = fixture(t)
  const unexpected = () => assert.fail('must not create or rename a group')
  insert('partial',{name:'Partial',members:members.slice(1)})
  insert('duplicate',{name:'Duplicate',members:[...members.slice(1),members[1]]})
  insert('remote',{name:'Remote',remoteMembers:[{botId:'remote'}]})
  insert('malformed',{name:'Malformed',remoteMembers:{}})
  assert.deepEqual(run(unexpected,{dryRun:true}), {name,status:'missing'})
  insert('custom',{name:'Factory Dev Team',members:members.toReversed()})
  const expected = {name:'Factory Dev Team',expectedName:name,status:'ready',id:'custom'}
  assert.deepEqual(run(unexpected,{dryRun:true}),expected)
  assert.deepEqual(run(unexpected),expected)
  assert.equal(existsSync(lockPath),false)
  insert('default')
  assert.deepEqual(run(unexpected),{name,status:'ready',id:'default'})
})

test('exact-name conflicts still take precedence over otherwise matching custom groups', t => {
  const {run,insert} = fixture(t)
  insert('custom',{name:'Custom'})
  insert('expected',{members:members.slice(1)})
  assert.throws(() => run(() => assert.fail()), /成员与绑定的岗位/)
  insert('variant',{name:name.toUpperCase()})
  assert.throws(() => run(() => assert.fail()), /群名冲突/)
})

test('ambiguous custom groups fail closed in both preview and sync', t => {
  for (const [other, reason] of [
    [{name:'Another team'},/多个 Orca 群组/],
    [{name:'custom',members:[]},/群名冲突/],
    [{name:'Custom',members:[]},/群名冲突/]
  ]) {
    const {run,insert} = fixture(t)
    insert('owner',{name:'Custom'})
    insert('other',other)
    for (const dryRun of [true,false]) assert.throws(() => run(() => assert.fail(),{dryRun}),reason)
  }
})
