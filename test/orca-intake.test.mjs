import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {intake,notifyRoom} from '../src/adapters/orca-intake.mjs'
import {ownerEvent} from '../src/adapters/orca-room-store.mjs'
import {enqueue,status,answerSpec,retry} from '../src/engine.mjs'
import {saveTicket,storage} from '../src/storage.mjs'

const seat={groupName:'Test Team',groupId:'one',botId:'coordinator',botName:'Test Coordinator',sessionId:'bot-group-member-test'}
const config={pipelines:{provider:'gh',repository:'org/test'}}
const locate=()=>seat
const operator={skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'sf-room-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  execFileSync('git',['init','-q'],{cwd:root})
  const store=storage(root,{create:true})
  let now=Date.now()+2000
  const previews=new Map()
  const send=(text,message=randomUUID(),options={})=>{
    const receive=()=>({text,id:message,createdAt:++now,previous:options.previous,previousReply:options.reply??previews.get(options.previous)})
    const result=intake(root,config,{}, {message,notice:options.notice},{verify:()=>{},receive,locate,now,...options})
    if (result.preview) previews.set(message,result.preview)
    return result
  }
  const find=id=>status(root).find(t=>t.id===id)
  const change=(id,data)=>saveTicket(store,{...find(id),...data},false,{at:new Date().toISOString(),stage:data.state})
  const ask=(id,round=0,count=1)=>{
    const q=()=>({round,questionId:randomUUID(),question:'Which?',options:['A','B']})
    change(id,{attempt:1,state:'needs-clarification',planning:{round,answers:[],pending:q(),remaining:Array.from({length:count-1},q)}})
  }
  return {root,send,find,ask,change}
}

test('Orca verifies exact live owner message and excludes automation, handoff, synthetic or other turns',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sf-orca-db-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const db=join(dir,'test.db')
  const sql=source=>execFileSync('sqlite3',[db,source])
  const members=[seat,...Array.from({length:6},(_,i)=>({botId:String(i),sessionId:'bot-group-member-'+i}))]
  const room={id:'one',name:seat.groupName,hostId:'local',members}
  const id=randomUUID(), now=Date.now()
  const m={id,groupId:'one',author:{kind:'owner'},turns:[{...seat,operationId:'run'}],text:'@Test Coordinator 提交需求 查看版本',createdAt:now}
  sql(`CREATE TABLE bot_groups(id,record);CREATE TABLE bot_group_messages(id PRIMARY KEY,group_id,record);
  INSERT INTO bot_groups VALUES('one','${JSON.stringify(room)}')`)
  const put=delta=>sql(`INSERT OR REPLACE INTO bot_group_messages VALUES('${id}','one','${JSON.stringify({...m,...delta})}')`)
  put({})
  assert.equal(ownerEvent(seat,id,db,now).text,'提交需求 查看版本')
  assert.throws(()=>ownerEvent(seat,randomUUID(),db,now))
  const next=randomUUID()
  const nextEvent={...m,id:next,text:'ok',createdAt:now+1}
  sql(`INSERT INTO bot_group_messages VALUES('${next}','one','${JSON.stringify(nextEvent)}')`)
  assert.equal(ownerEvent(seat,next,db,now+1).previous,undefined)
  sql(`UPDATE bot_group_messages SET record='${JSON.stringify({...m,turns:[{...m.turns[0],outcome:'success',reply:'preview'}]})}' WHERE id='${id}'`)
  assert.equal(ownerEvent(seat,next,db,now+1).previous,id)
  for(const extra of [{author:{kind:'bot'}},{automationRun:{}},{command:{}},{memorySource:'other'},{threadId:'child'},
    {triggeredBy:'worker'},{groupId:'two'},{createdAt:now-610000},{turns:[{...m.turns[0],outcome:'success'}]},
    {turns:[{...m.turns[0],sessionId:'another'}]},{turns:[...m.turns,...m.turns]}]){
    put(extra)
    assert.throws(()=>ownerEvent(seat,id,db,now))
  }
})

test('native intake submits once, requires bound confirmation and exposes only public progress',operator,t=>{
  const {root,send,find,change}=fixture(t)
  const message=randomUUID()
  const first=send('factory CLI需要支持查看版本',message)
  assert.equal(first.kind,'submitted')
  assert.equal(first.state,'queued')
  assert.equal(send('factory CLI需要支持查看版本',message).id,first.id)
  assert.equal(send('提交需求：你好吗？').kind,'chat')
  assert.equal(send('提交需求 token=example').kind,'declined')
  const code=()=>send('希望可以导出').next.match(/[A-F0-9]{8}/)[0]
  const old=code()
  code()
  assert.equal(send('确认提交 '+old).kind,'expired')
  assert.equal(send('确认提交 '+code(),undefined,{now:Date.now()+90000000}).kind,'expired')
  assert.equal(status(root).length,1)
  const confirm='确认提交 '+code()
  assert.equal(send(confirm).kind,'submitted')
  assert.equal(send(confirm).kind,'expired')
  change(first.id,{state:'held',error:'private detail'})
  assert.ok(!JSON.stringify(send('查进度 '+first.id)).includes('private detail'))
  retry(root,first.id)
  assert.equal(find(first.id).origin.adapter,'orca')
  change(first.id,{state:'planned',issue:{number:31}})
  assert.equal(send('查进度 #31').id,first.id)
  assert.equal(send('查进度 #31',undefined,{locate:()=>({...seat,groupId:'other'})}).kind,'unavailable')
  enqueue(root,{id:'MANUAL',title:'manual'})
  assert.equal(send('查进度 MANUAL').id,'MANUAL')
  assert.equal(send('查进度').kind,'identify')
})

test('round and question IDs survive multiple tickets, duplicate replies and simultaneous CLI use',operator,t=>{
  const {root,send,find,ask}=fixture(t)
  const a=send('提交需求 增加查看版本').id,b=send('提交需求 修复导出失败').id
  ask(a,0,2);ask(b)
  assert.equal(send('R1 Q1 A Q2 B').kind,'choose')
  assert.equal(find(a).planning.answers.length,0)
  assert.equal(send(a).state,'queued')
  assert.deepEqual(find(a).planning.answers.map(x=>x.answer),['A','B'])
  assert.equal(send(a).kind,'expired')
  assert.equal(send('回答 保留默认设置').id,b)
  ask(a,0,3)
  const partial=send(a+' R1 Q2 B')
  assert.deepEqual(partial.questions.map(q=>q.index),[1,3])
  assert.equal(send(a+' R1 Q1 A Q3 C').state,'queued')
  ask(a,1,2)
  assert.equal(send(a+' R1 Q1 A').kind,'expired')
  const first=find(a).planning.pending.questionId
  answerSpec(root,a,first,'from cli')
  assert.equal(send(a+' R2 Q1 A').kind,'clarify')
  assert.equal(send(a+' R2 回答 B').kind,'clarify')
  assert.equal(send(a+' R2 Q2 B').state,'queued')
  assert.deepEqual(find(a).planning.answers.map(x=>x.answer),['from cli','B'])
})

test('outbound notice is scoped to the live native automation and cannot echo a private question in Home',operator,t=>{
  const {root,send,find,ask}=fixture(t)
  const id=send('提交需求 修复导出失败').id
  ask(id)
  let sent
  notifyRoom(root,config,{},find(id),undefined,{locate,post:(s,data)=>{assert.equal(s,seat);sent=data}})
  assert.ok(!sent.prompt.includes('Which?'))
  const message=randomUUID()
  const options={notice:sent.token,read:()=>({messageId:message})}
  assert.equal(send('',randomUUID(),options).kind,'unavailable')
  assert.equal(send('',message,options).questions.length,1)
  assert.throws(()=>notifyRoom(root,config,{},find(id),undefined,{locate:()=>({...seat,groupId:'other'})}))
})

test('an owner can preview five natural answers and confirm the exact batch with ok',operator,t=>{
  const {send,find,ask}=fixture(t)
  const {id}=send('提交需求 查看版本')
  ask(id,1,5)
  const answers=['同时支持 factory -V','包名加版本号，例如 @org/pkg 0.8.0','无需 JSON','直接短路输出','保持离线']
  const preview=randomUUID()
  const result=send(answers.map(a=>'- '+a).join('\n'),preview)
  assert.equal(result.kind,'answer-preview')
  assert.equal(result.round,2)
  assert.deepEqual(result.answers.map(a=>a.value),answers)
  assert.equal(find(id).planning.answers.length,0)
  const confirmed=send('ok',undefined,{previous:preview})
  assert.equal(confirmed.count,5)
  assert.equal(confirmed.state,'queued')
  assert.deepEqual(find(id).planning.answers.map(a=>a.answer),answers)
  assert.equal(send('ok',undefined,{previous:preview}).kind,'chat')
})

test('answer previews expire on intervening turns, cancellation, answer changes and stale rounds',operator,t=>{
  const {root,send,ask,find}=fixture(t)
  const {id}=send('提交需求 查看版本')
  ask(id,1,2)
  const propose=()=>{
    const message=randomUUID()
    assert.equal(send('保持默认设置',message).kind,'answer-preview')
    return message
  }
  const confirm=(previous,opts={})=>send('确认',undefined,{previous,...opts})
  assert.equal(confirm(randomUUID()).kind,'chat')
  assert.equal(confirm(propose(),{reply:'预览失败'}).kind,'expired')
  propose()
  assert.equal(confirm(randomUUID()).kind,'expired')
  let p=propose()
  send('取消')
  assert.equal(confirm(p).kind,'chat')
  p=propose()
  send('查进度 '+id)
  assert.equal(confirm(p).kind,'chat')
  p=propose()
  assert.equal(confirm(p,{now:Date.now()+1000000}).kind,'chat')
  p=propose()
  ask(id,2,2)
  assert.equal(confirm(p).kind,'expired')
  p=propose()
  answerSpec(root,id,find(id).planning.pending.questionId,'manual')
  assert.equal(confirm(p).kind,'expired')
  assert.equal(confirm(propose()).state,'queued')
  assert.deepEqual(find(id).planning.answers.map(a=>a.answer),['manual','保持默认设置'])
})

test('natural answers never pick a ticket from parallel pending rounds',operator,t=>{
  const {send,ask,find}=fixture(t)
  const a=send('提交需求 查看版本').id,b=send('提交需求 配置看板').id
  ask(a,0,2);ask(b,0,2)
  assert.equal(send('现在怎么选？').kind,'chat')
  assert.equal(send('1. 红色\n2. 蓝色').kind,'choose')
  const previous=randomUUID()
  assert.equal(send(b,previous).kind,'answer-preview')
  assert.equal(send('OK',undefined,{previous}).count,2)
  assert.equal(find(a).planning.answers.length,0)
  assert.deepEqual(find(b).planning.answers.map(a=>a.answer),['红色','蓝色'])
})

test('multi-line clarification takes precedence over inferred requests and respects privacy',operator,t=>{
  const {root,send,ask,find,change}=fixture(t)
  const id=send('提交需求 导出').id
  ask(id,0,2)
  for (const s of ['增加导出按钮','增加导出按钮\n默认 CSV','显示状态栏\n默认 CSV','回答：红色\n蓝色']) {
    assert.equal(send(s).kind,'answer-preview')
    assert.equal(status(root).length,1)
  }
  assert.equal(send('增加导出按钮\nQ1 发布').kind,'clarify')
  assert.equal(status(root).length,1)
  const planning=find(id).planning
  planning.pending.question='/Users/hidden/secret'
  change(id,{state:'needs-clarification',planning})
  const result=send('保持默认')
  assert.equal(result.kind,'declined')
  assert.ok(!JSON.stringify(result).includes('hidden'))
  assert.equal(send('提交需求 新功能\n详细说明').kind,'submitted')
})
