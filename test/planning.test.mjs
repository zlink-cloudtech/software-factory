import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { planSpec, answer, SpecBlocked } from '../src/planning.mjs'
import { exampleSpec } from './spec-examples.mjs'
import { specReply } from './worker-fixture.mjs'

const bug = exampleSpec('bug')
const {tasks, ...requirements} = bug
function simulation(draft = requirements) {
  const item = {type:'bug',entry:'technical',base:'abc',attempt:1}
  const log = []
  const simulate = (replies,repairs = 2) => planSpec({
    item,repairs,checkpoint:(stage,data) => log.push([stage,data?.ok]),
    run: async (phase,spec,feedback) => {
      log.push([phase,feedback])
      if (phase === 'spec') return JSON.stringify(draft)
      if (phase === 'tech') assert.ok(!Object.hasOwn(JSON.parse(spec),'tasks'))
      if (phase === 'spec-check' && !replies.length) return specReply({role:'review',phase,spec}).text
      assert.ok(replies.length, 'unexpected call ' + phase)
      return JSON.stringify(replies.shift())
    }
  })
  return {item,log,simulate}
}

test('a separate repair precedes inspection and only checked material is returned',async () => {
  const {item,log,simulate} = simulation()
  const bad = {tasks:[]}
  const result = await simulate([{spec:requirements},bad,bug])
  assert.deepEqual(log.map(([stage]) => stage),['spec','spec-drafted','clarify','clarified','tech','tech-planned',
    'spec-gate','spec-fix','spec-revised','spec-check','spec-gate'])
  assert.match(log[7][1],/tasks/)
  assert.equal(result.digest,item.planning.gate.digest)
  assert.deepEqual(result.spec,bug)
  for (const check of ['PASS',{coverage:[{id:'AC1',evidence:'单'}],findings:[]}]) {
    await assert.rejects(simulate([check]),SpecBlocked)
    assert.equal(item.planning.gate,undefined)
  }
  await assert.rejects(simulation().simulate([{spec:requirements},bad],0),SpecBlocked)
  await assert.rejects(simulation('PASS').simulate([]),SpecBlocked)
})

test('unanswered fields survive retries independently and cannot be filled by repair',async () => {
  const {item,simulate,log} = simulation({...requirements,scope:'待澄清项：谁有权提交？',reproduce:'待补充：复现步骤'})
  await simulate([{question:'支持什么范围？'}])
  const plan = item.planning
  assert.equal(plan.pending.field,'scope')
  answer(plan,plan.pending.questionId,bug.scope)
  await assert.rejects(simulate([{spec:requirements}]),/必须先澄清/)
  await simulate([{question:'怎么复现？'}])
  assert.equal(plan.pending.field,'reproduce')
  answer(plan,plan.pending.questionId,bug.reproduce)
  await assert.rejects(simulate([{spec:{...requirements,scope:undefined}}]),/未回填/)
  assert.deepEqual((await simulate([{spec:requirements},{tasks}])).spec,bug)
  assert.equal(log.filter(([s]) => s === 'spec').length,1)
  assert.ok(!log.some(([s]) => s === 'spec-fix'))
})

test('a new unresolved decision survives a failed follow-up and more than five rounds',async () => {
  const {item,simulate} = simulation()
  await assert.rejects(simulate([{spec:{...requirements,scope:'待澄清'}},{spec:requirements}]),SpecBlocked)
  await assert.rejects(simulate([{spec:requirements}]),SpecBlocked)
  const plan = item.planning
  for (let i=1;i<=6;i++) {
    await simulate([{question:'问题'+i}])
    answer(plan,plan.pending.questionId,'答复'+i)
  }
  assert.equal(plan.answers.length,6)
  assert.equal(plan.gate,undefined)
  const actual = {...requirements,reproduce:'提交草稿后等待定时器触发，看板标注待答（待澄清）状态'}
  assert.deepEqual((await simulate([{spec:actual},{tasks}])).spec,{...actual,tasks})
})

test('structural repair cannot overwrite a previously answered decision',async () => {
  const {item,simulate} = simulation({...requirements,scope:'待确认'})
  await simulate([{question:'范围？'}])
  answer(item.planning,item.planning.pending.questionId,bug.scope)
  await assert.rejects(simulate([{spec:requirements},{tasks:[]},{...bug,scope:'全部订单'}]),/不得改动已答/)
  assert.equal(item.planning.gate,undefined)
})

test('a malformed or repeated question rejects the whole batch before any answer',async () => {
  const {item,simulate} = simulation()
  const first = {question:'提交入口？'}
  for (const questions of [
    [], Array.from({length:6},(_,i) => ({question:'问题'+i})),
    [first,{question:' 提交入口? '}], [first,{question:'谁？在哪？'}],
    [first,{question:'限制？',options:['本人',' 本人 ']}],
    [first,{question:'限制？',options:['本人']}], [first,{question:'过期？',answer:'否'}]
  ]) {
    await assert.rejects(simulate([{questions}]),SpecBlocked)
    assert.equal(item.planning.pending,undefined)
    assert.deepEqual(item.planning.answers,[])
  }
  await simulate([{questions:[first]}])
  answer(item.planning,item.planning.pending.questionId,'列表')
  await assert.rejects(simulate([{questions:[{question:'账号？'},first]}]),/重复/)
  assert.equal(item.planning.pending,undefined)
  assert.equal(item.planning.answers.length,1)
})

test('a batch binds distinct fields and only the current question accepts an answer',async () => {
  const {item,simulate} = simulation({...requirements,scope:'待确认',actual:'待确认'})
  const first = {question:'当前表现？',field:'actual'}
  const second = {question:'适用范围？'}
  await assert.rejects(simulate([{questions:[first,{...second,field:'actual'}]}]),SpecBlocked)
  await simulate([{questions:[first,second]}])
  const plan = item.planning
  assert.equal(plan.pending.field,'actual')
  assert.throws(() => answer(plan,plan.remaining[0].questionId,bug.scope),/问题已变更/)
  answer(plan,plan.pending.questionId,bug.actual)
  assert.equal(plan.pending.field,'scope')
  answer(plan,plan.pending.questionId,bug.scope)
  assert.deepEqual((await simulate([{spec:requirements},{tasks}])).spec,bug)
})

test('only the technical phase supplies tasks, and technical output cannot replace acceptance',async () => {
  const {item,simulate,log} = simulation()
  await assert.rejects(simulate([{spec:requirements},{tasks,acceptance:[]}]),SpecBlocked)
  assert.equal(item.planning.gate,undefined)
  assert.deepEqual((await simulate([{tasks}])).spec,bug)
  assert.deepEqual(log.map(([stage]) => stage),['spec','spec-drafted','clarify','clarified','tech','tech',
    'tech-planned','spec-check','spec-gate'])
})

test('an older unregistered specification must receive a fresh task plan before review',async () => {
  const {item,simulate,log} = simulation()
  const old = JSON.stringify({...requirements,tasks:[{...tasks[0],title:'待补充：过期任务'}]})
  item.planning = {answers:[],draft:old,spec:old}
  assert.deepEqual((await simulate([{tasks}])).spec,bug)
  assert.deepEqual(log.map(([stage]) => stage),['tech','tech-planned','spec-check','spec-gate'])
})

test('repairing an invalid task mapping cannot change the upstream goal',async () => {
  const {item,simulate} = simulation()
  const unknown = [{...tasks[0],acceptance:['AC9']}]
  await assert.rejects(simulate([{spec:requirements},{tasks:unknown},{...bug,goal:'改成批量下单'}]),/不得改写/)
  assert.equal(item.planning.gate,undefined)
  assert.deepEqual((await simulate([bug])).spec,bug)
})

test('task suggestions from draft and clarification never override the technical plan',async () => {
  const upstream = {...requirements,tasks:[{...tasks[0],title:'待确认：未经规划的任务'}]}
  const {item,simulate} = simulation(upstream)
  const result = await simulate([{spec:upstream},{tasks}])
  assert.deepEqual(JSON.parse(item.planning.draft),requirements)
  assert.deepEqual(result.spec,bug)
})

test('a registered legacy specification retains its exact digest and is independently reviewed',async () => {
  const {item,simulate,log} = simulation()
  const spec = JSON.stringify(bug)
  item.planning = {answers:[],draft:spec,spec}
  item.issue = {provider:'gh',digest:createHash('sha256').update(spec).digest('hex')}
  assert.equal((await simulate([])).digest,item.issue.digest)
  assert.deepEqual(log.map(([stage]) => stage),['spec-check','spec-gate'])
})

test('task identifier and missing field corrections cannot rewrite product goals or introduce unanswered tasks',async () => {
  const bad = {tasks:[{...tasks[0],id:'wrong'}]}
  for (const [before,after] of [
    [requirements,{...bug,goal:'更换用户目标'}],
    [{...requirements,actual:undefined},{...bug,goal:'更换用户目标'}],
    [requirements,{...bug,tasks:[{...tasks[0],title:'待澄清'}]}]
  ]) {
    const {item,simulate} = simulation()
    await assert.rejects(simulate([{spec:before},bad,after]),SpecBlocked)
    assert.equal(item.planning.gate,undefined)
    assert.equal(item.planning.pending,undefined)
    assert.deepEqual((await simulate([bug])).spec,bug)
  }
})

test('a missing check does not unlock another AC or a valid task title',async () => {
  const {item,simulate} = simulation()
  const extra = {id:'AC2',expected:'买家收到确认信息',verify:'检查收件箱'}
  const broken = {...requirements,acceptance:[...bug.acceptance,{...extra,verify:''}]}
  const linked = [{...tasks[0],acceptance:['AC1','AC2']}]
  const fixed = {...bug,acceptance:[...bug.acceptance,extra],tasks:linked}
  const other = {...bug.acceptance[0],expected:'订单被取消'}
  await assert.rejects(simulate([{spec:broken},{tasks:linked},{...fixed,acceptance:[other,extra]}]),/不得改写/)
  await assert.rejects(simulate([{...fixed,tasks:[{...linked[0],title:'删除订单'}]}]),/不得改写/)
  assert.equal(item.planning.gate,undefined)
  assert.deepEqual((await simulate([fixed])).spec,fixed)
})
