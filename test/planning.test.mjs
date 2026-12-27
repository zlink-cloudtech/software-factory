import test from 'node:test'
import assert from 'node:assert/strict'
import { planSpec, answer, SpecBlocked } from '../src/planning.mjs'
import { exampleSpec } from './spec-examples.mjs'
import { specReply } from './worker-fixture.mjs'

const bug = exampleSpec('bug')
function simulation(draft = bug) {
  const item = {type:'bug',base:'abc',attempt:1}
  const log = []
  const simulate = (replies,repairs = 2) => planSpec({
    item,repairs,checkpoint:(stage,data) => log.push([stage,data?.ok]),
    run: async (phase,spec,feedback) => {
      log.push([phase,feedback])
      if (phase === 'spec') return JSON.stringify(draft)
      if (phase === 'spec-check' && !replies.length) return specReply({role:'review',phase,spec}).text
      assert.ok(replies.length, 'unexpected call ' + phase)
      return JSON.stringify(replies.shift())
    }
  })
  return {item,log,simulate}
}

test('a separate repair precedes inspection and only checked material is returned',async () => {
  const {item,log,simulate} = simulation()
  const bad = {...bug, tasks:[]}
  const result = await simulate([{spec:bad},bug])
  assert.deepEqual(log.map(([stage]) => stage),['spec','spec-drafted','clarify','clarified','spec-gate',
    'spec-fix','spec-revised','spec-check','spec-gate'])
  assert.match(log[5][1],/tasks/)
  assert.equal(result.digest,item.planning.gate.digest)
  assert.deepEqual(result.spec,bug)
  for (const check of ['PASS',{coverage:[{id:'AC1',evidence:'单'}],findings:[]}]) {
    await assert.rejects(simulate([check]),SpecBlocked)
    assert.equal(item.planning.gate,undefined)
  }
  await assert.rejects(simulation().simulate([{spec:bad}],0),SpecBlocked)
  await assert.rejects(simulation('PASS').simulate([]),SpecBlocked)
})

test('unanswered fields survive retries independently and cannot be filled by repair',async () => {
  const {item,simulate,log} = simulation({...bug,scope:'待澄清项：谁有权提交？',reproduce:'待补充：复现步骤'})
  await simulate([{question:'支持什么范围？'}])
  const plan = item.planning
  assert.equal(plan.pending.field,'scope')
  answer(plan,plan.pending.questionId,bug.scope)
  await assert.rejects(simulate([{spec:bug}]),SpecBlocked)
  await simulate([{question:'怎么复现？'}])
  assert.equal(plan.pending.field,'reproduce')
  answer(plan,plan.pending.questionId,bug.reproduce)
  await assert.rejects(simulate([{spec:{...bug,scope:undefined}}]),/未回填/)
  await simulate([{spec:bug}])
  assert.equal(log.filter(([s]) => s === 'spec').length,1)
  assert.ok(!log.some(([s]) => s === 'spec-fix'))
})

test('a new unresolved decision survives a failed follow-up and the five-question bound',async () => {
  const {item,simulate} = simulation()
  await assert.rejects(simulate([{spec:{...bug,scope:'待澄清'}},{spec:bug}]),SpecBlocked)
  await assert.rejects(simulate([{spec:bug}]),SpecBlocked)
  const plan = item.planning
  for (let i=1;i<=5;i++) {
    await simulate([{question:'问题'+i}])
    answer(plan,plan.pending.questionId,'答复'+i)
  }
  await assert.rejects(simulate([{question:'问题6'}]),SpecBlocked)
  assert.equal(plan.gate,undefined)
  const actual = {...bug,reproduce:'提交草稿后等待定时器触发，看板标注待答（待澄清）状态'}
  assert.deepEqual((await simulate([{spec:actual}])).spec,actual)
})

test('structural repair cannot overwrite a previously answered decision',async () => {
  const {item,simulate} = simulation({...bug,scope:'待确认'})
  await simulate([{question:'范围？'}])
  answer(item.planning,item.planning.pending.questionId,bug.scope)
  await assert.rejects(simulate([{spec:{...bug,tasks:[]}},{...bug,scope:'全部订单'}]),/不得改动已答/)
  assert.equal(item.planning.gate,undefined)
})
