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

// Simulate a local operator inside the disposable test process, even when the suite runs under a factory worker.
test.beforeEach(t => {
  for (const key of ['FACTORY_WORKER','FACTORY_ROLE']) {
    const old = process.env[key]
    delete process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  }
})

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
  return { insert, run, database, lockPath, sql }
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

const defaults = {hostId:'local',revision:1,replyMode:{kind:'bot',botId:'id-approve'}}
const selectCoordinator = "UPDATE bot_groups SET record=json_set(record,'$.replyMode.botId','id-coordinator','$.revision',2)"

test('a new room reads back the coordinator or sets it once via the desktop and rechecks the bot ID', t => {
  for (const initiallyCorrect of [true,false]) {
    const {insert,run,sql,lockPath} = fixture(t)
    let clicks = 0
    const setCoordinator = request => {
      assert.equal(existsSync(lockPath),true)
      assert.equal(request.current,'approve')
      request.beforeSubmit()
      clicks++
      sql(selectCoordinator)
    }
    const result = run(() => {
      insert('room',defaults)
      if (initiallyCorrect) sql(selectCoordinator)
    },{setCoordinator})
    assert.equal(result.status,'created')
    assert.equal(result.reply.status,'ready')
    assert.equal(result.reply.current,'coordinator')
    assert.equal(result.reply.confirmation,undefined)
    assert.equal(clicks,initiallyCorrect ? 0 : 1)
    assert.equal(run(undefined,{setCoordinator}).reply.status,'ready')
    assert.equal(clicks,initiallyCorrect ? 0 : 1)
  }
})

test('a failed or unverified write never reports success and a retry preserves the existing room', t => {
  for (const locked of [false,true]) {
    const {insert,run,lockPath} = fixture(t)
    let clicks = 0
    const setCoordinator = () => {
      clicks++
      if (locked) throw Object.assign(Error('屏幕已锁定'),{code:'screen_locked'})
    }
    assert.throws(() => run(() => insert('room',defaults),{setCoordinator}), e =>
      e.next === 'factory group --dry-run' && (locked ? e.code === 'screen_locked' : e.message.includes('未回读')))
    assert.equal(existsSync(lockPath),false)
    const result = run(() => assert.fail('duplicate room'),{setCoordinator})
    assert.equal(result.reply.status,'mismatch')
    assert.equal(clicks,1)
  }
})

test('an existing custom room requires a matching preview before any write', t => {
  const {run,insert,sql} = fixture(t)
  const never = () => assert.fail('unexpected UI write')
  insert('room',{...defaults,name:'Owner group'})
  const preview = () => run(never,{dryRun:true,setCoordinator:never}).reply
  const first = preview()
  assert.equal(first.current,'approve')
  assert.equal(first.expectedName,bots[0].name)
  assert.match(first.next,/^factory group --confirm [\da-f]{24}$/)
  assert.equal(run(never,{setCoordinator:never}).reply.status,'mismatch')
  sql("UPDATE bot_groups SET record=json_set(record,'$.revision',2,'$.replyMode.kind','mentions')")
  assert.throws(() => run(never,{confirm:first.confirmation,setCoordinator:never}), /预览已失效/)
  const next = preview()
  assert.equal(next.current,'mentions')
  assert.notEqual(first.confirmation,next.confirmation)
  const res = run(never,{confirm:next.confirmation,setCoordinator(request) {
    assert.equal(request.name,'Owner group')
    request.beforeSubmit()
    sql("UPDATE bot_groups SET record=json_set(record,'$.replyMode.kind','bot')")
    sql(selectCoordinator)
  }})
  assert.equal(res.reply.status,'ready')
  assert.throws(() => run(never,{confirm:next.confirmation,setCoordinator:never}), /预览已失效/)
})

test('a preview cannot create a room, address another room, or outlive a change before the click', t => {
  const {run,insert,sql} = fixture(t)
  const never = () => assert.fail('unexpected UI write')
  const preview = () => run(never,{dryRun:true,setCoordinator:never}).reply
  assert.throws(() => run(never,{setCoordinator:never,confirm:'no'}), /预览已失效/)
  insert('a',defaults)
  const confirm = preview().confirmation
  assert.throws(() => run(never,{confirm,setCoordinator(request) {
    sql("UPDATE bot_groups SET record=json_set(record,'$.revision',2)")
    request.beforeSubmit()
    never()
  }}), /版本/)
  sql('DELETE FROM bot_groups')
  insert('b',defaults)
  assert.throws(() => run(never,{confirm,setCoordinator:never}), /预览已失效/)
  insert('a',{...defaults,name:'Second'})
  assert.equal(preview().confirmation,undefined)
})

test('unverified room metadata, foreign bot IDs and unrecognized reply modes only allow manual recovery', t => {
  for (const changes of [{id:'other'}, {hostId:'remote'}, {replyMode:{kind:'unknown'}},
    {replyMode:{kind:'bot',botId:'not-a-member'}}]) {
    const {run,insert} = fixture(t)
    insert('room',{...defaults,...changes})
    const result = run(undefined,{setCoordinator:() => assert.fail()})
    assert.equal(result.reply.status,'unknown')
    assert.equal(result.reply.confirmation,undefined)
    assert.match(result.reply.next,/factory group --dry-run/)
  }
})

test('an operator preview cannot be consumed from a worker process', t => {
  const {run,insert} = fixture(t)
  const setCoordinator = () => assert.fail('worker attempted calibration')
  insert('room',defaults)
  const {confirmation:confirm} = run(undefined,{dryRun:true,setCoordinator}).reply
  const old = process.env.FACTORY_ROLE
  try {
    process.env.FACTORY_ROLE = 'coordinator'
    assert.throws(() => run(undefined,{confirm,setCoordinator}), /无权/)
  } finally {
    if (old === undefined) delete process.env.FACTORY_ROLE
    else process.env.FACTORY_ROLE = old
  }
})
