import test from 'node:test'
import assert from 'node:assert/strict'
import { createGroupUI, setCoordinatorUI, waitForGroup } from '../src/adapters/orca-group-ui.mjs'
import { botMap } from '../src/contract.mjs'

const name = '设计 Team'
const bots = Object.entries(botMap()).map(([role,name]) => ({role,name,id:role}))

// Simulate Orca Computer Use, including changing indexes and a historical bot.
function fixture(modify = () => {}) {
  const calls = []
  let stage = 0
  function run(command, ...args) {
    if (command !== 'get-app-state') {
      calls.push([command,...args])
      stage++
      return
    }
    const rows = stage === 0 ? ['button 新建 bot、群聊或文件夹']
      : stage === 1 ? ['menu item 新建群聊'] : [
        'heading 新建群组',
        'text field (settable) 名称' + (stage >= 3 ? ', Value: ' + name : '') + ', Placeholder: 为你的群组命名',
        'check box Historical Bot, Value: 0',
        ...bots.map((b,i) => 'check box ' + b.name + ' 软件工厂, Value: ' + (stage > i+3 ? 1 : 0)),
        'button 创建'
      ]
    modify(rows,stage)
    return {window:{id:46},treeText:'App=com.stablyai.orca (pid 33)\n\n'+rows.map((r,i) => '\t'+(stage*100+i+1)+' '+r).join('\n')}
  }
  return {run,calls}
}

test('native group UI reads back the name and every chosen member before a single submit', () => {
  const {run,calls} = fixture()
  createGroupUI({name,bots:bots.toReversed()},run)
  assert.equal(calls.length,bots.length+4)
  assert.deepEqual(calls[2], ['type-text','--text',name,'--window-id','46','--element-index','202'])
  assert.deepEqual(calls.map(c => c.at(-1)), ['1','101','202','304','405','506','607','708','809','910','1011'])
})

function replies(change = () => {}) {
  const clicks = []
  const run = (cmd,...args) => {
    if (cmd !== 'get-app-state') {
      assert.equal(cmd,'click')
      clicks.push(args.at(-1))
      return
    }
    const items = ['所有 bots','仅在被提及时',...bots.map(b => b.name)]
    const labels = clicks.length ? items.map(v => 'menu item ' + v) :
      ['button 回复：' + bots.find(b => b.role === 'approve').name]
    const state = {window:{id:153}}
    change(labels,clicks.length,state)
    return {...state,treeText:'App=com.stablyai.orca (pid 12)\n' +
      labels.map((r,i) => '\t' + (clicks.length*100+i+1) + ' ' + r).join('\n')}
  }
  return {clicks,run}
}

test('the native replies menu must contain all seven bound names exactly once before calibration', () => {
  const {run,clicks} = replies()
  let checks = 0
  setCoordinatorUI({bots,current:'approve',beforeSubmit() {
    checks++
    assert.deepEqual(clicks,['1'])
  }},run)
  assert.equal(checks,1)
  assert.deepEqual(clicks,['1','103'])
  const en = replies((labels,stage) => {
    if (!stage) labels[0] = 'menu button Replies: Only when mentioned'
    else labels.splice(0,2,'menu item radio All bots','menu item radio Only when mentioned')
  })
  setCoordinatorUI({bots,current:'mentions',beforeSubmit(){}},en.run)
  assert.deepEqual(en.clicks,clicks)
})

test('wrong room, stale window, duplicate names, or stale preview never reach the write click', () => {
  for (const mutate of [
    rows => rows.pop(), rows => rows.push(rows[2]), rows => {rows[2]=rows[3]},
    rows => {rows[2]=rows[2].replace('menu item ','menu item (disabled) ')},
    (rows,state) => {state.window.id = 333}, (rows,state) => {state.treeDiff = true}
  ]) {
    const {run,clicks} = replies((rows,stage,state) => { if (stage) mutate(rows,state) })
    assert.throws(() => setCoordinatorUI({bots,current:'approve',beforeSubmit:() => assert.fail()},run),/已停止/)
    assert.deepEqual(clicks,['1'])
  }
  const {run,clicks} = replies()
  const beforeSubmit = () => { throw Error('binding changed') }
  assert.throws(() => setCoordinatorUI({bots,current:'mentions',beforeSubmit},run),/已停止/)
  assert.deepEqual(clicks,[])
  assert.throws(() => setCoordinatorUI({bots,current:'approve',beforeSubmit},run),/binding changed/)
  assert.deepEqual(clicks,['1'])
})

test('unverified UI state never submits and checkbox clicks are not retried', () => {
  for (const mutate of [
    a => a.push(a[3]), a => a.splice(4,1), a => {a[2]='check box Old, Value: 1'},
    a => {a[3]=a[3].replace('Value: 1','Value: 0')},
    a => {a[1]='text field Name, Value: Old'}, a => {a[0]='heading Manage members'}
  ]) {
    const {run,calls} = fixture((rows,s) => { if (s >= 4) mutate(rows) })
    assert.throws(() => createGroupUI({name,bots},run), /已停止/)
    assert.equal(calls.length,4)
  }
})

test('creation rejects long names and never resubmits after an uncertain response', () => {
  const {run,calls} = fixture()
  assert.throws(() => createGroupUI({name:'X'.repeat(65),bots},run),/64/)
  assert.throws(() => createGroupUI({name,bots:bots.filter(b=>b.role!=='tech')},run),/岗位/)
  assert.equal(calls.length,0)
  assert.throws(() => createGroupUI({name,bots},(...args) => {
    const result = run(...args)
    if (calls.length === bots.length+4) throw Error('screen_locked')
    return result
  }), /screen_locked/)
  assert.equal(calls.length,bots.length+4)
})

test('group --wait polls only a locked desktop, rechecks on every probe, and submits once', async () => {
  const calls = []
  const locked = Object.assign(Error('locked'), {code:'screen_locked'})
  let probes = 0
  const sync = preview => {
    calls.push(preview ? 'verify' : 'create')
    return {name, status:preview ? 'missing' : 'created'}
  }
  const options = {
    run: cmd => {
      calls.push(cmd)
      if (++probes < 3) throw locked
    },
    wait: () => calls.push('wait'),
    log: () => calls.push('log')
  }
  assert.equal((await waitForGroup(sync,options)).status,'created')
  assert.deepEqual(calls,['verify','get-app-state','log','wait','verify','get-app-state','wait','verify','get-app-state','create'])
  calls.length = 0
  await assert.rejects(waitForGroup(preview => {
    const result = sync(preview)
    if (!preview) throw locked
    return result
  },options), /locked/)
  assert.deepEqual(calls,['verify','get-app-state','create'])
})

test('ready groups, conflicts, changed bindings and non-lock errors bypass creation', async () => {
  const never = () => assert.fail('unexpected operation')
  const ready = {name,status:'ready'}
  const options = {run:never, wait:never, log:never}
  assert.equal(await waitForGroup(() => ready,options),ready)
  await assert.rejects(waitForGroup(() => { throw Error('members changed') },options),/members changed/)
  await assert.rejects(waitForGroup(() => ({status:'missing'}),{
    ...options, run: () => { throw Error('permissions') }
  }),/permissions/)
  let changed = false
  await assert.rejects(waitForGroup(preview => {
    assert.ok(preview)
    if (changed) throw Error('ID changed')
    return {name,status:'missing'}
  }, {
    run: () => { throw Object.assign(Error(),{code:'screen_locked'}) },
    wait: () => { changed = true },
    log() {}
  }),/ID changed/)
  const {run,calls} = fixture()
  assert.throws(() => createGroupUI({name,bots,beforeSubmit:() => { throw Error('changed') }},run), /changed/)
  assert.equal(calls.length,bots.length+3)
})
