import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { planSpec, answer, SpecBlocked } from '../src/planning.mjs'
import { exampleSpec } from './spec-examples.mjs'
import { specReply } from './worker-fixture.mjs'

const bug = exampleSpec('bug')

function simulation(draft = bug) {
  const item = {type:'bug',entry:'technical',base:'abc',attempt:1}
  const log = []
  const simulate = (replies,repairs = 2) => planSpec({
    item,repairs,checkpoint:(stage,data) => log.push([stage,data?.ok]),
    run: async (phase,spec,feedback) => {
      log.push([phase,feedback])
      if (phase === 'spec') return JSON.stringify(draft)
      if (phase === 'tech') throw Error('需求线不再调用 tech 阶段')
      if (phase === 'spec-check' && !replies.length) return specReply({role:'review',phase,spec}).text
      assert.ok(replies.length, 'unexpected call ' + phase)
      return JSON.stringify(replies.shift())
    }
  })
  return {item,log,simulate}
}

test('a separate repair precedes inspection and only checked material is returned',async () => {
  const {item,log,simulate} = simulation()
  const broken = {...bug,acceptance:[]}
  const result = await simulate([{spec:broken},bug])
  assert.deepEqual(log.map(([stage]) => stage),['spec','spec-drafted','clarify','clarified',
    'spec-gate','spec-fix','spec-revised','spec-check','spec-gate'])
  assert.match(log[5][1],/acceptance/)
  assert.equal(result.digest,item.planning.gate.digest)
  assert.deepEqual(result.spec,bug)
  for (const check of ['PASS',{coverage:[{id:'AC1',evidence:'单'}],findings:[]}]) {
    await assert.rejects(simulate([{spec:bug},check]),SpecBlocked)
    assert.equal(item.planning.gate,undefined)
  }
  await assert.rejects(simulation().simulate([{spec:broken},{spec:broken}],0),SpecBlocked)
  await assert.rejects(simulation('PASS').simulate([]),SpecBlocked)
})

test('no implementation tasks are generated on any demand-line path or type',async () => {
  // Both entries go through spec -> clarify -> spec-check without a tech phase.
  for (const entry of ['technical','product']) {
    const item = {type:'bug',entry,base:'abc',attempt:1}
    const log = []
    await planSpec({
      item,repairs:2,
      checkpoint:() => {},
      run: async (phase,spec) => {
        log.push(phase)
        if (phase === 'spec') return JSON.stringify(bug)
        if (phase === 'spec-check') return JSON.stringify({coverage:[{id:'AC1',evidence:'订单显示已提交'}],findings:[]})
        return JSON.stringify({spec:bug})
      }
    })
    assert.ok(!log.includes('tech'), JSON.stringify(log))
    assert.deepEqual(Object.keys(JSON.parse(item.planning.spec)).sort(),Object.keys(bug).sort())
    assert.ok(!Object.hasOwn(JSON.parse(item.planning.spec),'tasks'))
  }
})

test('unanswered fields survive retries independently and cannot be filled by repair',async () => {
  const {item,simulate,log} = simulation({...bug,scope:'待澄清项：谁有权提交？',reproduce:'待补充：复现步骤'})
  await simulate([{question:'支持什么范围？'}])
  const plan = item.planning
  assert.equal(plan.pending.field,'scope')
  answer(plan,plan.pending.questionId,bug.scope)
  await assert.rejects(simulate([{spec:{...bug,scope:'待澄清项：谁有权提交？'}}]),/必须先澄清/)
  await simulate([{question:'怎么复现？'}])
  assert.equal(plan.pending.field,'reproduce')
  answer(plan,plan.pending.questionId,bug.reproduce)
  await assert.rejects(simulate([{spec:{...bug,scope:undefined}}]),/未回填/)
  assert.deepEqual((await simulate([{spec:bug}])).spec,bug)
  assert.equal(log.filter(([s]) => s === 'spec').length,1)
  assert.ok(!log.some(([s]) => s === 'spec-fix'))
})

test('a new unresolved decision survives a failed follow-up and more than five rounds',async () => {
  const {item,simulate} = simulation()
  await assert.rejects(simulate([{spec:{...bug,scope:'待澄清'}},{spec:bug}]),SpecBlocked)
  await assert.rejects(simulate([{spec:bug}]),SpecBlocked)
  const plan = item.planning
  for (let i=1;i<=6;i++) {
    await simulate([{question:'问题'+i}])
    answer(plan,plan.pending.questionId,'答复'+i)
  }
  assert.equal(plan.answers.length,6)
  assert.equal(plan.gate,undefined)
  const actual = {...bug,reproduce:'提交草稿后等待定时器触发，看板标注待答（待澄清）状态'}
  assert.deepEqual((await simulate([{spec:actual}])).spec,actual)
})

test('structural repair cannot overwrite a previously answered decision',async () => {
  const {item,simulate} = simulation({...bug,scope:'待确认'})
  await simulate([{question:'范围？'}])
  answer(item.planning,item.planning.pending.questionId,bug.scope)
  await assert.rejects(simulate([{spec:{...bug,acceptance:[]}},{...bug,scope:'全部订单'}]),/不得改动已答/)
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
  const {item,simulate} = simulation({...bug,scope:'待确认',actual:'待确认'})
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
  assert.deepEqual((await simulate([{spec:bug}])).spec,bug)
})

test('a registered legacy specification retains its exact digest and is independently reviewed',async () => {
  const {item,simulate,log} = simulation()
  const spec = JSON.stringify({...bug,tasks:[{id:'T1',title:'历史任务',acceptance:['AC1']}]})
  item.planning = {answers:[],draft:spec,spec}
  item.issue = {provider:'gh',digest:createHash('sha256').update(spec).digest('hex')}
  const legacyPlan = JSON.stringify({...bug,tasks:[{id:'T1',title:'历史任务',acceptance:['AC1']}]})
  // The registered legacy ticket keeps its digest; the stored spec is unchanged.
  item.planning.planned = true
  const result = await simulate([])
  assert.equal(result.digest,item.issue.digest)
  assert.deepEqual(log.map(([stage]) => stage),['spec-check','spec-gate'])
  void legacyPlan
})

test('an older unregistered specification loses stale tasks and receives a fresh plan',async () => {
  const {item,simulate,log} = simulation()
  const old = JSON.stringify({...bug,tasks:[{id:'T1',title:'待补充：过期任务',acceptance:['AC1']}]})
  item.planning = {answers:[],draft:old,spec:old}
  const result = await simulate([])
  assert.deepEqual(result.spec,bug)
  assert.ok(!log.some(([stage]) => stage === 'tech'))
})

test('repairing an invalid acceptance mapping cannot change the upstream goal',async () => {
  const {item,simulate} = simulation()
  const unknown = {...bug,acceptance:[{id:'AC1',expected:'订单显示已提交',verify:''}]}
  await assert.rejects(simulate([{spec:unknown},{...bug,goal:'改成批量下单'}]),/不得改写/)
  assert.equal(item.planning.gate,undefined)
  assert.deepEqual((await simulate([bug])).spec,bug)
})

test('task suggestions from draft and clarification never enter the specification',async () => {
  const upstream = {...bug,tasks:[{id:'T1',title:'待确认：未经规划的任务',acceptance:['AC1']}]}
  const {item,simulate} = simulation(upstream)
  const result = await simulate([{spec:upstream}])
  assert.ok(!Object.hasOwn(JSON.parse(item.planning.draft),'tasks'))
  assert.ok(!Object.hasOwn(result.spec,'tasks'))
  assert.equal(result.spec.goal,bug.goal)
})

test('missing check and repair corrections cannot rewrite answered goals',async () => {
  const extra = {id:'AC2',expected:'买家收到确认信息',verify:'检查收件箱'}
  const broken = {...bug,acceptance:[...bug.acceptance,{...extra,verify:''}]}
  const fixed = {...bug,acceptance:[...bug.acceptance,extra]}
  const other = {...bug.acceptance[0],expected:'订单被取消'}
  const {item,simulate} = simulation()
  await assert.rejects(simulate([{spec:broken},{acceptance:[]},{...fixed,acceptance:[other,extra]}]),/不得改写/)
  assert.equal(item.planning.gate,undefined)
  assert.deepEqual((await simulate([fixed])).spec,fixed)
})
