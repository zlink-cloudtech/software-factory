import test from 'node:test'
import assert from 'node:assert/strict'
import { answer, clarify, SpecBlocked } from '../src/clarification.mjs'

const create = draft => ({draft:JSON.stringify(draft), answers:[]})
const scan = (plan,reply) => clarify(plan,() => JSON.stringify(reply),() => {})
const save = plan => JSON.parse(JSON.stringify(plan))

test('a batch survives reloads and only the last answer enables another scan',async () => {
  const draft = {goal:'导出订单'}
  let plan = create(draft)
  const questions = Array.from({length:5},(_,i) => ({question:'问题'+i+'？'}))
  const calls = []
  const run = reply => clarify(plan,(phase,feedback,round) => {
    calls.push([phase,round])
    return JSON.stringify(reply)
  },stage => calls.push(stage))
  await run({questions})
  const batch = [plan.pending,...plan.remaining]
  assert.deepEqual(batch.map(q => q.question),questions.map(q => q.question))
  assert.equal(new Set(batch.map(q => q.questionId)).size,5)
  for (const q of batch) {
    plan = save(plan)
    await run({spec:draft})
    assert.deepEqual(plan.pending,q)
    assert.equal(q.round,0)
    const next = plan.remaining[0]
    if (next) assert.throws(() => answer(plan,next.questionId,'跳题'),/问题已变更/)
    for (const value of [' ',null,'\0','a'.repeat(4097)])
      assert.throws(() => answer(plan,q.questionId,value),/非空/)
    answer(plan,q.questionId,' 自定义 ')
    assert.deepEqual(plan.answers.at(-1),{...q,answer:'自定义'})
    assert.throws(() => answer(plan,q.questionId,'重放'),/问题已变更/)
  }
  assert.equal(plan.pending,undefined)
  assert.equal(plan.remaining,undefined)
  assert.deepEqual(calls,[['clarify',0]])
  await assert.rejects(scan(plan,{question:' 问题０? '}),/重复/)
  await run({questions:[{question:'新问题？',options:['是','否']}]})
  assert.equal(plan.pending.round,1)
  assert.throws(() => answer(plan,batch[0].questionId,'过期'),/问题已变更/)
  answer(plan,plan.pending.questionId,'是')
  await run({spec:draft})
  await run({question:'不再扫描'})
  assert.equal(plan.answers.length,6)
  assert.equal(plan.spec,plan.draft)
  assert.deepEqual(calls,[['clarify',0],['clarify',1],['clarify',2],'clarified'])
})

test('invalid batches, duplicate questions and injected metadata leave no partial state',async () => {
  const plan = create({scope:'待确认'})
  const first = {question:'范围？'}
  const six = Array.from({length:6},(_,i) => ({question:String(i)}))
  for (const bad of [null,{},'PASS',{spec:[]},{questions:[]},{questions:six},{questions:first},
    {questions:[first],spec:{}},{...first,questions:[first]},...[
      null,first,{question:' '},{question:'A？B?'},{question:'a\nb'},{question:'a'.repeat(1601)},
      {field:'other'},{field:'scope'},{questionId:'重放'},{answer:'已代答'},{options:['A']},{options:['A',' A ']}
    ].map(entry => ({questions:[first,entry && {question:'其他？',...entry}]}))]) {
    await assert.rejects(scan(plan,bad),SpecBlocked)
    assert.deepEqual(plan,create({scope:'待确认'}))
  }
  await assert.rejects(clarify(plan,() => 'PASS',assert.fail),SpecBlocked)
})

test('only answered fields can be filled, including legacy and revised drafts',async () => {
  const plan = create({goal:'待确认',scope:'待定',ux:{journey:'TBD'},users:'待澄清'})
  plan.pending = {questionId:'legacy',question:'目标？',field:'goal',options:[]}
  answer(plan,'legacy','查询')
  await scan(plan,{questions:[{question:'流程？',field:'ux.journey'},{question:'范围？'}]})
  assert.equal(plan.pending.round,1)
  assert.equal(plan.pending.field,'ux.journey')
  answer(plan,plan.pending.questionId,'登录后查询')
  assert.equal(plan.pending.field,'scope')
  answer(plan,plan.pending.questionId,'订单')
  const spec = {goal:'查询',scope:'订单',ux:{journey:'登录后查询'},users:'客服'}
  await assert.rejects(scan(plan,{spec}),/必须先澄清未决字段 users/)
  await scan(plan,{question:'角色？'})
  assert.equal(plan.pending.field,'users')
  answer(plan,plan.pending.questionId,'客服')
  await assert.rejects(scan(plan,{spec:{...spec,ux:{}}}),/未回填/)
  await scan(plan,{spec})
  plan.unresolved = JSON.stringify({...spec,metrics:'待补充'})
  plan.since = plan.answers.length
  delete plan.spec
  const fixed = {...spec,metrics:'2 秒'}
  await assert.rejects(scan(plan,{spec:fixed}),/必须先澄清/)
  await scan(plan,{question:'耗时？'})
  answer(plan,plan.pending.questionId,'2 秒')
  await assert.rejects(scan(plan,{spec:{...fixed,scope:'全部'}}),/不得改动已答/)
  await scan(plan,{spec:fixed})
  assert.equal(plan.unresolved,undefined)
  assert.equal(plan.since,undefined)
  assert.deepEqual(JSON.parse(plan.spec),fixed)
})
