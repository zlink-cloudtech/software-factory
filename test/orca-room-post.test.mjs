import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectSchedule, scheduleTurn } from '../src/adapters/orca-room-post.mjs'

const id = n => '00000000-0000-4000-8000-00000000000' + n
const seat = {
  groupId: id(1), groupName: 'Example Team', botId: id(2),
  botName: "Team O'Brien $(printf changed) Planner", sessionId: 'bot-group-member-' + id(3)
}
const token = 'SF_' + 'a'.repeat(32)
const turn = { token, subject: 'Private ticket title', prompt: token + '\n单次说明 " $(printf changed) \' &\n\n' }
const owner = { id: id(4), home: true, homeOf: 'owner' }
const room = { id: seat.sessionId, title: seat.groupName, home: false }
const chats = { bot: seat.botName, chats: [room, owner] }
const receipt = { orcaSessionId: owner.id, requestId: id(5) }
const local = ['--environment','local','--json']

// The isolated PATH cannot reach a real Orca even if the command changes.
function sandbox(t) {
  const path = mkdtempSync(join(tmpdir(),'factory-room-'))
  t.after(() => rmSync(path,{ recursive:true,force:true }))
  symlinkSync(process.execPath, join(path,'node'))
  symlinkSync('/bin/cat', join(path,'cat'))
  const shell = 'orca() { node -e \'console.log(JSON.stringify(process.argv.slice(1)))\' -- "$@"; }\n'
  const execute = message => spawnSync('/bin/sh',['-c',shell + message.split('\n').at(-1)], {
    env:{ PATH:path }, cwd:path, encoding:'utf8', timeout:5000
  })
  return { path, execute }
}

test('one named local seat uses its own owner Home once and returns only the receipt IDs', t => {
  const calls = []
  const result = scheduleTurn(seat, turn, args => {
    calls.push(args)
    return calls.length === 1 ? chats : { receipt, private: 'hidden' }
  })
  assert.deepEqual(result, { requestId: id(5), homeId: owner.id })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], ['bot','chats','--bot',seat.botId,...local])
  const message = calls[1][3]
  assert.deepEqual(calls[1], ['agent','send',owner.id,message,...local])
  assert.ok(!message.includes(turn.subject) && !message.includes('单次说明'))
  assert.match(message, /不得重试/)

  const { execute } = sandbox(t)
  const before = Date.now()
  const child = execute(message)
  assert.equal(child.status, 0, child.stderr)
  const args = JSON.parse(child.stdout)
  const by = args[args.indexOf('--by') + 1]
  assert.deepEqual(args, ['automations','create','--name','Factory ' + token,'--bot',seat.botName,
    '--runs-in','chat:' + seat.sessionId,'--once','--by',by,'--prompt',turn.prompt,...local])
  assert.ok(Date.parse(by) >= before + 9000 && Date.parse(by) <= Date.now() + 10000)
})

test('a private file handoff verifies bytes before dispatch and again at scheduling time', t => {
  const { path, execute } = sandbox(t)
  const promptFile = join(path, "prompt ' $(printf changed)")
  const prompt = turn.prompt.trimEnd()
  writeFileSync(promptFile, prompt, {mode:0o600})
  const calls = []
  const run = args => { calls.push(args); return calls.length === 1 ? chats : {receipt} }
  scheduleTurn(seat,{...turn,prompt,promptFile},run)
  const message = calls[1][3]
  assert.ok(message.includes('$(cat ') && !message.includes(Buffer.from(prompt).toString('base64')))
  const child = execute(message)
  assert.equal(child.status, 0, child.stderr)
  const args = JSON.parse(child.stdout)
  assert.equal(args[args.indexOf('--prompt')+1],prompt)
  const dispatch = diff => scheduleTurn(seat,{prompt,promptFile,token,...diff},run)
  const link = join(path,'linked')
  symlinkSync(promptFile,link)
  assert.throws(() => dispatch({promptFile:link}))
  assert.throws(() => dispatch({prompt:turn.prompt}))
  assert.throws(() => dispatch({promptFile:'relative'}))
  chmodSync(promptFile,0o644)
  assert.throws(() => dispatch({}))
  chmodSync(promptFile,0o600)
  writeFileSync(promptFile,prompt.replace('单次','调换'))
  assert.throws(() => dispatch({}))
  assert.equal(calls.length,2)
  const failed = execute(message)
  assert.notEqual(failed.status,0)
  assert.equal(failed.stdout,'')
})

test('invalid identifiers and payloads are rejected before any call', () => {
  const calls = []
  const run = args => calls.push(args)
  for (const diff of [{groupId:'unknown'}, {botId:'--bot'}, {sessionId:id(3)}, {sessionId:seat.sessionId+' '},
    {botName:'bad\nname'}, {botName:'--json'}, {groupName:''}]) {
    assert.throws(() => scheduleTurn({...seat,...diff},turn,run))
    assert.throws(() => inspectSchedule({...seat,...diff},token,run))
  }
  for (const diff of [{token:token+'x'}, {prompt:'missing'}, {prompt:token+'\0'}, {prompt:token+'字'.repeat(1500)}]) {
    assert.throws(() => scheduleTurn(seat,{...turn,...diff},run))
  }
  assert.deepEqual(calls,[])
})

test('missing or ambiguous chats and bot name mismatches never dispatch', () => {
  for (const response of [null, {...chats,bot:'other'}, ...[
    [room], [owner], [room,owner,owner], [owner,room,room], [room,{...owner,homeOf:'other'}],
    [room,{...owner,id:'bogus'}], [owner,{...room,title:'other'}], [owner,{...room,id:'other'}],
    [owner,room,{...room,id:'other'}], [owner,{...room,home:true}]
  ].map(rows => ({...chats,chats:rows}))]) {
    const calls = []
    assert.throws(() => scheduleTurn(seat,turn,args => { calls.push(args); return response }), /Orca/)
    assert.equal(calls.length,1)
  }
})

test('lost or mismatched send receipts never retry', () => {
  for (const bad of [null, {}, {receipt:{...receipt,requestId:'bad'}}, {receipt:{...receipt,orcaSessionId:id(9)}}]) {
    const calls = []
    assert.throws(() => scheduleTurn(seat,turn,args => {
      calls.push(args)
      return calls.length === 1 ? chats : bad
    }), /禁止重发/)
    assert.equal(calls.length,2)
  }
})

test('owner lookup consumes the deadline and cannot authorize a late or aborted send', t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  for (const action of ['timeout','abort','short','ready']) {
    const deadline = now + 20000
    const controller = new AbortController()
    const timeouts = []
    const schedule = () => scheduleTurn(seat,{...turn,deadline,signal:controller.signal}, (args, ms) => {
      timeouts.push(ms)
      if (args[0] === 'agent') return {receipt}
      if (action === 'abort') controller.abort()
      now += action === 'timeout' ? 20000 : action === 'short' ? 11000 : 5000
      return chats
    })
    if (action === 'ready') {
      assert.equal(schedule().requestId,receipt.requestId)
      assert.deepEqual(timeouts,[20000,15000])
    } else {
      assert.throws(schedule,action === 'abort' ? {name:'AbortError'} : /超时|时间不足/)
      assert.deepEqual(timeouts,[20000])
    }
  }
})

test('an instruction that reaches Home too late cannot create the automation', t => {
  const { execute } = sandbox(t)
  t.mock.method(Date, 'now', () => 1000)
  let message
  scheduleTurn(seat,{...turn,deadline:21000},args => {
    if (args[0] === 'bot') return chats
    message = args[3]
    return {receipt}
  })
  const child = execute(message)
  assert.notEqual(child.status,0)
  assert.equal(child.stdout,'')
})

test('one matching local chat automation is distinguishable from absence or conflict', () => {
  const bot = { botId:seat.botId, runsIn:'chat', chat:{ sessionId:seat.sessionId, title:seat.groupName }, resultsTo:'chat' }
  const row = { id:id(6), name:'Factory '+token, bot, once:{by:Date.now()+25000}, rrule:null, executionTargetType:'local' }
  const inspect = automations => inspectSchedule(seat,token,args => {
    assert.deepEqual(args,['automations','list',...local])
    return {automations}
  })
  assert.equal(inspect([{...row,name:'unrelated'}]),null)
  assert.deepEqual(inspect([row]),{automationId:id(6)})
  assert.throws(() => inspect(null))
  assert.throws(() => inspect([row,row]))
  for (const diff of [{id:'bad'}, {once:null}, {once:{by:'tomorrow'}}, {once:{by:0}}, {rrule:'daily'},
    {executionTargetType:'remote'}, ...[{botId:id(9)}, {runsIn:'home'}, {chat:{sessionId:id(5)}},
      {chat:{...bot.chat,title:'other'}}, {resultsTo:'home'}].map(change => ({bot:{...bot,...change}}))]) {
    assert.throws(() => inspect([{...row,...diff}]),/禁止重发/)
  }
})
