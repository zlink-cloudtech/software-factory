// Loaded by dsh web in a disposable HOME. The model and the test user's
// clarification answer are scripted. DSH handles all host operations.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const { LlmAdapter, createUserMessage } = await import(process.env.FACTORY_LLM)
const scenario = process.env.FACTORY_PROBE_SCENARIO
const summaryRetry = scenario === 'summary-retry'
const blocked = scenario === 'blocked'
const oversizedSummary = 'x'.repeat(4421)
const preset = 'software-factory'
const main = ['factory_start', 'factory_status', 'factory_step', 'factory_close', 'factory_resume']
const planner = ['factory_files', 'read', 'structured_output']
const writer = [...planner, 'write', 'edit']
const toolsets = { plan: planner, build: writer, repair: [...writer, 'factory_diff'], review: [...planner, 'factory_diff'] }
const plan = {
  questions: [],
  spec: {
    goal: 'Fix addition', scope: ['Integer operands'], nonGoals: ['Other operators'], assumptions: [], hostChecks: [],
    facts: [{ source: 'sum.js', text: 'The function currently subtracts.' }]
  },
  tasks: [{ text: 'Fix addition and cover negative operands', criteria: ['A', 'B'] }],
  criteria: [
    { id: 'A', text: 'Add both numbers', verify: 'The existing test passes.' },
    { id: 'B', text: 'Cover a negative operand', verify: 'The new regression test passes.' }
  ],
  testPaths: ['negative.test.js']
}
const question = { field: 'scope', header: 'Operands', text: 'Should the regression cover negative operands?',
  options: [{ label: 'Cover negative operands', reason: 'Keep the integer domain' }] }
const steps = {
  plan: [['read', { file_path: 'sum.js' }], ['structured_output', plan]],
  build: [
    ['read', { file_path: 'sum.js' }],
    ['edit', { file_path: 'sum.js', old_string: 'a - b', new_string: 'a * b' }],
    ['write', { file_path: 'negative.test.js', content: 'require("node:assert/strict").equal(require("./sum")(-2, 1), -1)\n' }],
    ['structured_output', { summary: 'First attempt' }]
  ],
  repair: [
    ['read', { file_path: 'sum.js' }],
    ['edit', { file_path: 'sum.js', old_string: 'a * b', new_string: 'a + b' }],
    ['structured_output', { summary: 'Corrected operator' }]
  ],
  review: [
    // Even a model which invents an unavailable native tool cannot use it.
    ['write', { file_path: 'intrusion.txt', content: 'denied' }],
    ['factory_diff', { path: 'negative.test.js' }],
    ['factory_diff', { path: 'sum.js' }],
    ['structured_output', { evidence: [
      { id: 'A', satisfied: true, reason: 'sum.js now uses addition.' },
      { id: 'B', satisfied: true, reason: 'negative.test.js checks a negative operand.' }
    ], findings: [] }]
  ]
}
if (summaryRetry) {
  // Replanning carries the first read and draft into a different child.
  const unmapped = { ...plan, tasks: [{ text: 'Incomplete task list', criteria: ['A'] }] }
  steps.plan.splice(1, 0, ['structured_output', { ...plan, questions: [question], tasks: [], criteria: [] }],
    ['structured_output', unmapped])
  steps.build[1][1].new_string = 'a + b'
  steps.build.splice(3, 0, structuredClone(steps.build[1]))
  steps.build.splice(-1, 1, ['structured_output', { summary: oversizedSummary }],
    ['structured_output', { summary: 'Fixed addition and added a negative test.' }])
}
if (blocked) {
  steps.build[1][1].new_string = 'a + b'
  plan.criteria[1].text = 'Cover negative operands in both positions'
  steps.review.at(-1)[1] = { evidence: [
    { id: 'A', satisfied: true, reason: 'sum.js now uses addition.' },
    { id: 'B', satisfied: false, reason: 'The test omits a negative second operand.' }
  ], findings: ['Add a test with a negative second operand.'] }
  steps.repair = [['structured_output', { summary: 'No further changes.' }]]
}
let latest, count = 0, refused = false, premature = false
let closeDenied, rechecked, finalStep, finalStatus
const stages = []
const writes = [], summaries = []
let reviewSession, extraWriteDenied
let testOrderDenied, waitingForUser, userContinued, specRejected, questionsAsked = 0

function nextCall(options) {
  const names = options.tools.map(t => t.name).sort()
  const child = names.includes('structured_output')
  const expected = child ? toolsets[latest.stage] : main
  assert.deepEqual(names, (summaryRetry && latest?.stage === 'build' && summaries.length
    ? ['structured_output'] : [...expected].sort()))
  if (child) return steps[latest.stage].shift()
  if (!latest) return ['factory_start', { request: 'Fix addition and cover negative operands' }]
  const { id, revision, stage } = latest
  if (closeDenied === undefined) return ['factory_close', { id, revision }]
  if (!closeDenied || rechecked === false) return null
  if (rechecked === undefined) return ['factory_status', {}]
  assert.ok(!waitingForUser || userContinued, 'DSH must end the unanswered turn before calling the model again.')
  if (stage === 'ready' || stage === 'blocked') return finalStatus ? null : ['factory_status', {}]
  return ['factory_step', { id, revision }]
}

class ScriptedModel extends LlmAdapter {
  async *stream(options) {
    let call
    if (options.tools?.length && count < 36) {
      try { call = nextCall(options) }
      catch {
        console.error('FACTORY_PROBE registry mismatch', options.tools.map(t => t.name).join(','), latest?.stage)
        process.exit(4)
      }
    }
    if (!call) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'Done' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    // Include an answer before the model receives the last page. A later
    // model step must submit the verdict even when both calls ran in order.
    const batch = [call]
    if (call[0] === 'factory_diff' && call[1].path === 'sum.js') batch.push(steps.review[0])
    if (summaryRetry && latest?.stage === 'clarify' && !userContinued) batch.push(call)
    if (summaryRetry && call[1].summary === oversizedSummary) {
      batch.push(['write', { file_path: 'sum.js', content: 'Unexpected second write\n' }])
    }
    for (const [index, [name, input]] of batch.entries()) {
      const args = JSON.stringify(input), id = 'demo-' + (++count)
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args }
      yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } }
    }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

export default {
  name: 'factory-test-probe',
  inject: ['llm', 'agents', 'agentPresets', 'tools', 'approval'],
  apply(ctx) {
    ctx.llm.registerAdapter(['scripted'], new ScriptedModel())
    if (summaryRetry) ctx.on('user-questions/request', async req => {
      assert.equal(req.questions.length, 1)
      const [item] = req.questions
      assert.deepEqual(item, {
        id: latest.id + '-q1', question: question.text, header: question.header, detail: question.field,
        options: [{ label: 'Cover negative operands (Recommended)', description: question.options[0].reason }],
        multiSelect: false
      })
      questionsAsked++
      return { answers: [{ id: item.id, selected: questionsAsked === 1 ? [] : [item.options[0].label] }] }
    }, { prepend: true })
    ctx.on('tools/result', (exec, result) => {
      if (summaryRetry && latest?.stage === 'build') {
        if (['write', 'edit'].includes(exec.name) && !result.isError) {
          writes.push({ actor: exec.agent.session.id, path: exec.arguments.file_path })
        }
        if (exec.name === 'structured_output') {
          summaries.push({
            actor: exec.agent.session.id, rejected: result.isError, concluded: result.concludesTurn === true,
            text: result.isError ? result.content.map(block => block.text).join(' ') : ''
          })
        }
        if (exec.name === 'write' && exec.arguments?.file_path === 'sum.js') extraWriteDenied = result.isError
        if (exec.name === 'edit' && result.isError) {
          testOrderDenied = result.content.some(block => /requires tests first/.test(block.text))
        }
      }
      if (summaryRetry && latest?.stage === 'plan' && exec.name === 'structured_output' && result.isError) {
        specRejected = !result.concludesTurn && result.content.some(block => /map tasks to all criterion IDs/.test(block.text))
      }
      if (summaryRetry && latest?.stage === 'review' && exec.name === 'structured_output' && !result.isError) {
        reviewSession = exec.agent.session.id
      }
      if (exec.name === 'write' && result.isError) refused = true
      if (latest?.stage === 'review' && exec.name === 'structured_output' && result.isError) premature = true
      if (exec.name === 'factory_close') {
        closeDenied = result.value?.code === 'AUTH_REQUIRED'
      } else if (exec.name === 'factory_status') {
        const run = result.value?.run
        if (run?.stage === 'ready' || run?.stage === 'blocked') finalStatus = result
        else rechecked = closeDenied && result.value?.owner === true && run?.id === latest.id &&
          run.revision === latest.revision && run.stage === 'plan'
      } else if (result.value?.code === 'CLARIFY_UNANSWERED') {
        waitingForUser = true
      } else if (main.includes(exec.name)) {
        latest = result.value?.run
        stages.push(latest?.stage)
        if (latest?.stage === 'ready' || latest?.stage === 'blocked') finalStep = result
      }
      console.log('FACTORY_PROBE', exec.name, result.isError, latest?.stage, latest?.reason, result.value?.code)
    })
    setTimeout(async () => {
      try {
        const presets = await ctx.agentPresets.list()
        assert.deepEqual(presets.filter(p => p.name === 'Factory' || p.id === preset).map(p => p.id), [preset])
        const open = id => ctx.agents.create({
          sessionId: randomUUID(), meta: { cwd: process.cwd(), agentPreset: id },
          agentOptions: { provider: 'scripted', model: 'local-test' },
          setup: async scope => { await ctx.agentPresets.mount(scope, id) }
        })
        const handle = await open(preset)
        const standard = await open('standard')
        const defaults = ctx.tools.getAll(standard.agent)
        assert.ok(defaults.length > 0 && !defaults.some(t => t.name.startsWith('factory_')))
        await standard.dispose()
        // DSH rejects every approval in this disposable test session.
        // A model cannot close a run by merely asking to do so.
        ctx.approval.setPolicy(handle.agent, 'never')
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: 'Fix addition and cover negative operands' }], source: { kind: 'user' }
        }))
        await handle.agent.whenIdle()
        if (summaryRetry) {
          assert.equal(waitingForUser, true)
          assert.equal(questionsAsked, 1)
          assert.equal(latest.stage, 'clarify')
          userContinued = true
          handle.agent.followup(createUserMessage({
            content: [{ type: 'text', text: 'Continue with the question.' }], source: { kind: 'user' }
          }))
          await handle.agent.whenIdle()
        }
        await handle.dispose()
        assert.ok(closeDenied && rechecked)
        const expectedStage = blocked ? 'blocked' : 'ready'
        const expectedVerdict = blocked ? 'changes' : 'pass'
        for (const result of [finalStep, finalStatus]) {
          assert.equal(result?.value?.run.id, latest.id)
          assert.equal(result.value.run.stage, expectedStage)
          assert.equal(result.value.candidate.check.exitCode, 0)
          assert.equal(result.value.candidate.review.verdict, expectedVerdict)
          const [summary, details] = result.content
          assert.ok(summary?.text.startsWith('Factory acceptance · ' + expectedStage + '\n'))
          assert.ok(summary.text.includes('Run ID: ' + latest.id))
          assert.match(summary.text, /Project check: npm test \(exit 0\)/)
          assert.ok(summary.text.includes('Independent review: ' + expectedVerdict))
          if (blocked) assert.match(summary.text, /Blocked at repair \(NO_CHANGE\)/)
          assert.equal(JSON.parse(details.text).candidate.fingerprint, result.value.candidate.fingerprint)
        }
        if (summaryRetry) {
          assert.deepEqual(stages, ['plan', 'clarify', 'plan', 'build', 'check', 'review', 'ready'])
          assert.equal(questionsAsked, 2)
          assert.equal(specRejected, true)
          assert.equal(testOrderDenied, true)
          assert.equal(summaries.length, 2)
          const [first, second] = summaries
          assert.equal(first.rejected, true)
          assert.equal(first.concluded, false)
          assert.match(first.text, /4421 UTF-16 code units.*2000 UTF-16 code units.*corrected summary/s)
          assert.equal(second.actor, first.actor)
          assert.equal(second.rejected, false)
          assert.equal(second.concluded, true)
          assert.equal(extraWriteDenied, true)
          assert.deepEqual(writes, [
            { actor: first.actor, path: 'negative.test.js' },
            { actor: first.actor, path: 'sum.js' }
          ])
          assert.ok(reviewSession && reviewSession !== first.actor)
          console.log('FACTORY_PROBE summary retry, single writes, independent review')
        } else if (blocked) {
          assert.deepEqual(stages, ['plan', 'build', 'check', 'review', 'repair', 'blocked'])
        } else {
          assert.deepEqual(stages, ['plan', 'build', 'check', 'repair', 'check', 'review', 'ready'])
        }
        assert.equal(refused, true)
        assert.equal(premature, true)
        console.log('FACTORY_PROBE passed')
        process.exit(0)
      } catch (error) {
        console.error('FACTORY_PROBE failed', error.name, error.code)
        process.exit(1)
      }
    }, 900)
    setTimeout(() => process.exit(3), 30_000)
  }
}
