import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { botMap } from '../src/contract.mjs'
import { resolveSeat, readTurn } from '../src/adapters/orca-room-store.mjs'

const team = {name:'Factory',prefix:'Dev'}
const bots = Object.entries(botMap({},undefined,team)).map(([role,name]) => ({role,name,id:'bot-'+role,status:'ready'}))
const members = bots.map(bot => ({botId:bot.id, sessionId:'bot-group-member-'+bot.role}))
const seat = {groupId:"room'1",groupName:'Manual Team',botName:'Dev Planner', ...members[1]}
const token = 'SF_'+'a1'.repeat(16)
const receipt = {messageId:'dispatch',operationId:'operation',automationId:'automation',runId:'run'}
const prompt = 'Job [' + token + ']'
const by = Date.parse('2026-01-02T12:00:00.000Z')
const notice = '\n\n[Orca: it is 2026-01-02T12:00:00.000Z, the time you were asked to act at. This is the only run.]'
const delayed = '\n\n[Orca: this was due at 2026-01-02T12:00:00.000Z, the time you were asked to act at. This is the only run.]'
const automation = {id:receipt.automationId,name:'Factory '+token,bot:{botId:seat.botId},once:{by}}
const turn = {operationId:receipt.operationId,botName:seat.botName,...members[1]}
const message = {
  id:receipt.messageId, groupId:seat.groupId, author:{kind:'owner'},text:prompt,
  automationRun:{runId:receipt.runId,automation,trigger:'scheduled',scheduledFor:by,instructionsLength:prompt.length}, turns:[turn]
}
const literal = text => "'" + text.replaceAll("'","''") + "'"
const json = obj => literal(JSON.stringify(obj))

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'factory-seat-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const db = join(dir,'orchestration.db')
  const sql = query => execFileSync('sqlite3',['-init','/dev/null',db,query])
  const room = (extra = {}) => sql('INSERT OR REPLACE INTO bot_groups VALUES (' + literal(seat.groupId) + ',' +
    json({id:seat.groupId,name:seat.groupName,members:members.toReversed(),...extra}) + ')')
  const insert = (extra = {}, id = message.id, groupId = message.groupId) =>
    sql('INSERT OR REPLACE INTO bot_group_messages VALUES (' +
      [literal(id),literal(groupId),json({...message,...extra})].join(',') + ')')
  sql('CREATE TABLE bot_groups(id TEXT PRIMARY KEY,record TEXT); CREATE TABLE bot_group_messages(id TEXT PRIMARY KEY,group_id TEXT,record TEXT)')
  room()
  return {
    db, room, insert, resolve: extra => resolveSeat({team,bots,role:'spec',...extra},db),
    read: () => readTurn(seat,token,db,prompt)
  }
}

test('seat resolves by role, exact bot IDs and a unique native room session without creating anything', t => {
  const f = fixture(t)
  assert.deepEqual(f.resolve(),seat)
  assert.deepEqual(f.resolve({role:'tech'}), {
    ...seat, botName:'Dev Tech Planner', botId:'bot-tech', sessionId:'bot-group-member-tech'
  })
  assert.throws(() => f.resolve({bots:bots.filter(b => b.role !== 'tech')}),/岗位/)
  assert.throws(() => f.resolve({role:'other'}),/岗位/)
  assert.throws(() => f.resolve({bots:[...bots.slice(1),bots[1]]}),/岗位/)
  assert.throws(() => f.resolve({bots:bots.map(b => ({...b,name:'other'}))}),/岗位/)
  for (const sessionId of [undefined,'','home','bot-group-member-',members[3].sessionId]) {
    f.room({members:[{...members[0],sessionId},...members.slice(1)]})
    assert.throws(f.resolve,/群成员会话/)
  }
  f.room({members:members.slice(1)})
  assert.throws(f.resolve,/尚未找到/)
  rmSync(f.db)
  assert.throws(f.resolve,/只读/)
  assert.throws(f.read,/只读/)
  assert.equal(existsSync(f.db),false)
})

test('only the exact owner dispatch in this room may provide a final answer', t => {
  const {read,insert} = fixture(t)
  insert({id:'other',groupId:'elsewhere'},'other','elsewhere')
  insert({id:'partial',text:token+'a'},'partial')
  insert({id:'prefixed',text:'other_'+token},'prefixed')
  insert({id:'chat',author:{kind:'bot'}},'chat')
  insert({id:'owner',automationRun:undefined},'owner')
  assert.equal(read(),null)
  insert({turns:[{...turn,reply:'intermediate'}]})
  assert.deepEqual(read(),receipt)
  insert({turns:[{...turn,outcome:'success',reply:'evidence\nPASS',handedOff:[]}]})
  assert.deepEqual(read(),{...receipt,text:'evidence\nPASS'})
  insert({id:'duplicate'},'duplicate')
  assert.throws(read,/重复/)
})

test('a replaced session, wrong turn or mismatched automation fails closed', t => {
  const {db,read,room,insert} = fixture(t)
  for (const invalid of [null,'',token.toUpperCase(),token+"' OR 1=1 --"]) {
    assert.throws(() => readTurn(seat,invalid,db),/令牌/)
  }
  for (const altered of [
    {id:'wrong'}, {groupId:'other'}, {turns:[]}, {turns:[turn,turn]},
    {turns:[{...turn,botId:'other'}]}, {turns:[{...turn,botName:'other'}]},
    {turns:[{...turn,operationId:''}]}, {turns:[{...turn,sessionId:'home'}]},
    {automationRun:{automation}},
    ...[{name:token},{id:''},{bot:{botId:'other'}}].map(change =>
      ({automationRun:{...message.automationRun,automation:{...automation,...change}}}))
  ]) {
    insert(altered)
    assert.throws(read,/不匹配/)
  }
  insert()
  room({members:members.map(m => m.botId === seat.botId ? {...m,sessionId:'bot-group-member-new'} : m)})
  assert.throws(read,/会话已变更/)
  room({remoteMembers:[{botId:'other'}]})
  assert.throws(read,/冲突/)
})

test('incomplete, handed-off and unsuccessful replies never leak text as a verdict', t => {
  const {insert,read} = fixture(t)
  for (const altered of [{outcome:'error'},{outcome:'cancelled'},{reply:''},{handedOff:['other']}]) {
    insert({turns:[{...turn,outcome:'success',reply:'wrong\nPASS',...altered}]})
    const {failure,...result} = read()
    assert.match(failure,/Orca/)
    assert.deepEqual(result,receipt)
  }
})

test('a fast final reply still requires the original prompt and a matching one-shot schedule', t => {
  const {db,insert,read} = fixture(t)
  const final = {turns:[{...turn,outcome:'success',reply:'evidence\nPASS'}]}
  insert({text:prompt + delayed})
  assert.deepEqual(read(),receipt)
  insert({...final,text:prompt + delayed})
  assert.deepEqual(read(),{...receipt,text:'evidence\nPASS'})
  insert({...final,text:prompt + notice})
  assert.deepEqual(read(),{...receipt,text:'evidence\nPASS'})
  assert.throws(() => readTurn(seat,token,db),/原文/)
  for (const changed of [
    {trigger:'manual'}, {trigger:undefined}, {scheduledFor:by+1}, {scheduledFor:String(by)},
    {automation:{...automation,once:undefined}},
    ...[undefined,0,-1,1.5,Number.MAX_SAFE_INTEGER+1,String(by)].map(value =>
      ({scheduledFor:value,automation:{...automation,once:{by:value}}}))
  ]) {
    insert({...final,automationRun:{...message.automationRun,...changed}})
    assert.throws(read,/一次性排程/)
  }
  for (const text of [
    prompt + delayed.replace('12:00','12:01'), prompt + delayed + ' extra', prompt + notice + delayed,
    prompt + delayed.replace('this was due at','due at'), 'changed ' + prompt + delayed,
    'changed '+prompt, prompt+' ', prompt + notice + '\nextra', prompt + '\n\n[Orca: extra]',
    prompt + notice.replace('12:00','13:00'), prompt + notice + notice
  ]) {
    insert({...final,text})
    assert.throws(read,/正文/)
  }
  insert({...final,automationRun:{...message.automationRun,instructionsLength:prompt.length+1}})
  assert.throws(read,/正文/)
})
