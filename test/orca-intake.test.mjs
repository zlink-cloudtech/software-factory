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
  const send=(text,message=randomUUID(),options={})=>{
    const receive=()=>({text,id:message,createdAt:++now})
    return intake(root,config,{}, {message,notice:options.notice},{verify:()=>{},receive,locate,now,...options})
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
