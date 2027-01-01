import { test } from 'node:test'
import assert from 'node:assert/strict'
import { limits, mainTools, outputs } from '../src/contract.mjs'
import { decide } from '../src/core/delivery.mjs'
import { validChangeSummary } from '../src/core/rules.mjs'
import { bindHost } from '../src/dsh/bindings.mjs'
import { apply } from '../src/dsh/plugin.mjs'
import { planningSkill, roleScope } from '../src/dsh/roles.mjs'
import { digest } from '../src/identity.mjs'
import { checked, design, designReview, plan, review } from './fixture.mjs'

const root = '/project'
const actor = (id, header = {}, depth) => ({
  session: { id, header: { id, ...header } }, options: { subagentDepth: depth }
})
const child = (id, parentSession = 'main') =>
  actor(id, { origin: 'subagent', delegationDepth: 1, parentSession }, 1)
const signal = new AbortController().signal
const view = {
  allow(path) { assert.equal(path, 'sum.js') }
}
const provider = {
  continuable: true, inheritsParentContext: false, capabilities: { outputSchema: true, depthLimit: true }
}

// Mirror the public registry, guard and immutable result boundaries without
// starting a host or reading a user's DSH configuration.
function context() {
  const names = [...mainTools, 'factory_files', 'factory_diff', 'read', 'write', 'edit',
    'structured_output', 'bash', 'subagent', 'run_code']
  const all = new Map(names.map(name => [name, { name }]))
  const ctx = {
    registered: all,
    tools: {
      register(tool) { all.set(tool.name, tool) },
      setRoot(registry) {
        ctx.registry = registry
        registry.include({ get: name => all.get(name), getAll: () => [...all.values()] })
      },
      guard(fn) { ctx.guard = fn }
    },
    on(name, fn) { assert.equal(name, 'tools/result'); ctx.result = fn },
    workingDirectory: { host: () => undefined, get: () => root },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root, writableRoots: ['/extra'] }) },
    fs: { sandboxMode: 'workspace-write' },
    shell: { sandboxMode: 'workspace-write', resolve: request => request },
    subagents: { getProvider: name => name === 'spawn' && provider }
  }
  return ctx
}

function fixture() {
  const ctx = context()
  const scope = roleScope(ctx)
  const parent = actor('main')
  const host = bindHost(ctx, scope, { agent: parent, name: 'factory_step' }, root)
  const names = agent => ctx.registry.getAll(agent).map(t => t.name).sort()
  return { ctx, scope, parent, host, names }
}

function registeredDiff() {
  const ctx = context()
  apply(ctx)
  return ctx.registered.get('factory_diff')
}

function task(stage, abort = signal) {
  const files = [{ path: 'sum.js' }, { path: 'sum.test.js' }]
  const candidate = { files, summary: 'writer claim', review: { findings: ['prior opinion'] } }
  const run = { stage, request: 'Fix addition', plan, command: 'npm test', candidates: [candidate] }
  return { run, childId: stage, view, signal: abort, stats: { denied: 0 } }
}

test('preset isolates simultaneous roles, parent identities and released child sessions', () => {
  const { ctx, parent, scope, names } = fixture()
  const expected = {
    architect: ['factory_files', 'read', 'structured_output'],
    design_review: ['factory_files', 'read', 'structured_output'],
    product: ['factory_files', 'read', 'structured_output'],
    build: ['edit', 'factory_files', 'read', 'structured_output', 'write'],
    review: ['factory_diff', 'factory_files', 'read', 'structured_output'],
    repair: ['edit', 'factory_diff', 'factory_files', 'read', 'structured_output', 'write']
  }
  const bindings = Object.keys(expected).map(stage => scope.bind(stage, { stage, parent: 'main', root, view, signal }))
  assert.deepEqual(names(parent), [...mainTools].sort())
  for (const [stage, allowed] of Object.entries(expected)) {
    const agent = child(stage)
    assert.deepEqual(names(agent), allowed)
    assert.deepEqual(names(child(stage, 'other')), [])
    assert.deepEqual(names(actor(stage)), [])
    for (const name of ['read', 'edit', 'bash', 'subagent', 'run_code', 'factory_step']) {
      assert.equal(Boolean(ctx.registry.get(name, agent)), allowed.includes(name))
      assert.equal(ctx.guard({ agent, name, arguments: { file_path: 'sum.js' }, toolStep: { agent } }) === undefined, allowed.includes(name))
    }
    for (const input of [{ file_path: '../outside' }, { sandbox_permissions: 'require_escalated' }, { justification: 'reason' }]) {
      assert.ok(ctx.guard({ agent, name: 'read', arguments: { file_path: 'sum.js', ...input } }))
    }
    for (const extra of [{ host: { id: 'remote' } }, { parent: {} }]) {
      assert.ok(ctx.guard({ agent, name: 'read', arguments: { file_path: 'sum.js' }, ...extra }))
    }
  }
  assert.deepEqual(names({ ...child('repair'), options: { subagentDepth: 2 } }), [])
  for (const id of ['main', 'repair', '']) {
    assert.throws(() => scope.bind(id, { stage: 'build', parent: 'main' }), { code: 'CAPABILITY_MISSING' })
  }
  bindings.forEach(binding => binding.release())
  for (const stage of Object.keys(expected)) assert.deepEqual(names(child(stage)), [])
})

test('ordinary and rewind sessions have distinct identities, side and malformed sessions have no tools', async () => {
  const ctx = context()
  apply(ctx)
  const rewind = actor('rewind', { origin: 'rewind', parentSession: 'main' }, 0)
  const status = ctx.registry.get('factory_status', rewind)
  assert.ok(status)
  assert.equal(ctx.guard({ agent: rewind, name: 'factory_close' }), undefined)
  for (const agent of [
    actor('fork', { parentSession: 'main' }), actor('side', { origin: 'side' }), actor('other', { origin: 'other' }),
    actor('rewind', { origin: 'rewind' }), actor('main', { origin: 'rewind', parentSession: 'main' }),
    actor('nested', { origin: 'rewind', parentSession: 'main', delegationDepth: 1 }),
    actor('nested', { origin: 'rewind', parentSession: 'main' }, 1), actor('nested', { delegationDepth: 1 }),
    actor('other', { id: 'main' }), child('unknown'), undefined
  ]) {
    assert.deepEqual(ctx.registry.getAll(agent), [])
    assert.ok(ctx.guard({ name: 'factory_status', agent }))
    assert.equal((await status.execute({}, { agent, signal })).code, 'CAPABILITY_MISSING')
  }
  ctx.workingDirectory.host = () => 'remote'
  assert.equal((await status.execute({}, { agent: rewind, signal })).code, 'CAPABILITY_MISSING')
})

test('spawn must isolate its context and support depth limits and structured output', async () => {
  for (const changes of [
    { inheritsParentContext: true }, { continuable: false },
    { capabilities: { outputSchema: true } }, { capabilities: { depthLimit: true } }
  ]) {
    const { ctx, host } = fixture()
    ctx.subagents.getProvider = () => ({ ...provider, ...changes })
    ctx.subagents.startActivation = () => assert.fail('unsuitable provider activated')
    await assert.rejects(host.delegate(task('build')), { code: 'CAPABILITY_MISSING' })
  }
})

test('guard rechecks the local workspace, sandbox capabilities and policy per call', () => {
  for (const change of [
    ctx => { ctx.workingDirectory.host = () => 'remote' },
    ctx => { ctx.workingDirectory.get = () => '/other' },
    ctx => { ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access', workspaceRoot: root }) },
    ctx => { ctx.fs.sandboxMode = undefined },
    ctx => { ctx.shell.sandboxMode = undefined }
  ]) {
    const { ctx, host, parent } = fixture()
    host.assertLocal()
    change(ctx)
    assert.throws(host.assertLocal, { code: 'CAPABILITY_MISSING' })
    assert.ok(ctx.guard({ name: 'factory_status', agent: parent }))
  }
})

test('native clarification forwards the question, the run deadline and a host timeout', async () => {
  const { ctx, host, parent } = fixture()
  const question = Object.freeze({ id: 'run-q1', question: 'Which scope?', header: 'Scope', detail: 'scope' })
  const answer = { answers: [{ id: question.id, selected: [], custom: 'Keep it local' }] }
  ctx.userQuestions = {
    async ask(input) {
      assert.deepEqual(input, { agent: parent, questions: [question], signal, timeoutMs: limits.approvalMs })
      return answer
    }
  }
  assert.equal(await host.ask(question, signal), answer)
  ctx.userQuestions.ask = async () => { throw Error('host did not answer') }
  await assert.rejects(host.ask(question, signal), { code: 'CLARIFY_UNANSWERED' })
})

test('only successful native planning attaches the skill the host supplied', async () => {
  const { ctx, host } = fixture()
  ctx.subagents.startActivation = async options => ({
    childId: options.childId,
    result: Promise.resolve({ stopReason: 'completed', structured: plan }),
    dispose() {}
  })
  const planned = await host.delegate(task('product'))
  assert.deepEqual(planned.planningSkill, planningSkill)
  assert.equal(Object.hasOwn(await host.delegate(task('build')), 'planningSkill'), false)
})

test('invalid writer summaries keep the same child open with only the summary tool', () => {
  for (const stage of ['build', 'repair']) {
    const { ctx, scope, names } = fixture()
    const agent = child(stage)
    const stats = { denied: 0 }
    const input = { stage, parent: 'main', root, view, signal, stats }
    const { release } = scope.bind(stage, input)
    const other = scope.bind('other', input)
    const submit = args => ({ agent, name: 'structured_output', arguments: args })
    const edit = { agent, name: 'edit', arguments: { file_path: 'sum.js' } }
    const boundary = { summary: '😀'.repeat(limits.summaryUnits / 2) }
    assert.equal(boundary.summary.length, limits.summaryUnits)
    assert.ok(validChangeSummary(boundary))
    assert.equal(ctx.guard(submit(boundary)), undefined)
    assert.equal(ctx.guard(edit), undefined)
    const oversized = submit({ summary: boundary.summary + 'a' })
    assert.match(ctx.guard(oversized), /2001 UTF-16 code units.*2000 UTF-16 code units/s)
    ctx.result(oversized, { isError: true })
    assert.equal(stats.denied, 0)
    assert.deepEqual(names(agent), ['structured_output'])
    assert.ok(names(child('other')).includes('edit'))
    assert.ok(ctx.guard(edit))
    for (const malformed of [{ summary: '  ' }, { summary: 'a\u0000' }, { summary: 'done', other: true }]) {
      assert.equal(validChangeSummary(malformed), false)
      assert.match(ctx.guard(submit(malformed)), /corrected summary/)
    }
    assert.equal(ctx.guard(submit(boundary)), undefined)
    assert.deepEqual(names(agent), ['structured_output'])
    release()
    other.release()
    assert.deepEqual(names(agent), [])
  }
})

test('each recovery request identifies the exact DSH call and run without disclosing the task', async () => {
  const { ctx, scope, parent } = fixture()
  const run = { id: 'test-run', revision: 42, request: 'private task text' }
  const asks = []
  ctx.approval = { async request(input) { asks.push(input); return 'rejected' } }
  for (const [action, label] of [['resume', '恢复'], ['close', '关闭']]) {
    const name = 'factory_' + action
    const callId = 'call-' + action
    const host = bindHost(ctx, scope, { agent: parent, name, callId }, root)
    assert.equal(await host.confirm(action, run, signal), 'rejected')
    const ask = asks.at(-1)
    assert.equal(ask.agent, parent)
    assert.equal(ask.signal, signal)
    assert.equal(ask.toolName, name)
    assert.equal(ask.callId, callId)
    assert.ok(ask.reason.includes(label) && ask.reason.includes(run.id) && ask.reason.includes('42'))
    assert.ok(!ask.reason.includes(run.request))
  }
  assert.equal(asks.length, 2)
})

test('only successful native writes are observed, and an invalid receipt blocks the role', async () => {
  const { ctx, host } = fixture()
  const agent = child('build')
  const request = task('build')
  const recorded = []
  request.view = {
    ...view,
    record(path, value) {
      if (!value.after) throw Error('invalid receipt')
      recorded.push([path, value.after])
    }
  }
  ctx.subagents.startActivation = () => {
    const call = () => ({ agent, name: 'edit', arguments: { file_path: 'sum.js' } })
    const failed = call(), success = call(), invalid = call()
    for (const exec of [failed, success, invalid]) assert.equal(ctx.guard(exec), undefined)
    assert.deepEqual(recorded, [])
    ctx.result(failed, { isError: true })
    ctx.result(success, { isError: false, value: { after: 'fixed' } })
    ctx.result(invalid, { isError: false, value: {} })
    return { childId: 'build', result: { stopReason: 'completed', structured: { summary: 'done' } }, dispose() {} }
  }
  await assert.rejects(host.delegate(request), { code: 'BAD_RESULT' })
  assert.deepEqual(recorded, [['sum.js', 'fixed']])
  assert.equal(request.stats.denied, 0)
})

test('a full diff page fits the DSH tool content limit without escaping its body or changing the result', async () => {
  const tool = registeredDiff()
  const path = ['"'.repeat(255), '"'.repeat(254), '"'].join('/')
  assert.equal(path.length, 512)
  const offset = (Math.floor(limits.patchBytes / limits.diffPage) - 1) * limits.diffPage
  for (const text of [
    '\\'.repeat(limits.diffPage), '"'.repeat(limits.diffPage), '\n'.repeat(limits.diffPage),
    '🧩' + '中'.repeat(limits.diffPage - 1)
  ]) {
    const next = offset + limits.diffPage
    const value = Object.freeze({ path, offset, text, next })
    const content = tool.output.render({}, value)
    assert.deepEqual(content, [{ type: 'text', text: JSON.stringify({ path, offset, next }) + '\n' + text }])
    assert.ok([...content[0].text].length <= 8192)
  }
  const denied = await tool.execute({ path }, { agent: child('unbound'), signal })
  assert.equal(denied.ok, false)
  assert.deepEqual(tool.output.render({}, denied), [{ type: 'text', text: JSON.stringify(denied) }])
})

test('a large owner result remains valid JSON and retains the question and candidate decision evidence', () => {
  const ctx = context()
  apply(ctx)
  const status = ctx.registered.get('factory_status')
  const question = Object.freeze({
    field: 'scope', text: 'Which scope?', header: 'Scope',
    options: [{ label: 'Default', reason: 'Use the supported setup' }]
  })
  const review = {
    verdict: 'pass', reviewer: digest('reviewer'), fingerprint: digest('worktree'),
    evidence: [{ id: 'A', satisfied: true, reason: '"'.repeat(1000) }], findings: []
  }
  const check = { exitCode: 0, command: 'npm test', fingerprint: review.fingerprint, durationMs: 123, hints: [] }
  const candidate = {
    round: 1, writer: digest('writer'), fingerprint: review.fingerprint,
    files: [{ path: 'sum.js' }], summary: 'x'.repeat(2000), check, review
  }
  const value = Object.freeze({
    ok: true, owner: true, run: { id: 'run', revision: 3, stage: 'blocked', rounds: 1 },
    question, blocker: { code: 'BAD_RESULT', message: 'Inspect the files.' }, command: 'npm test',
    matches: false, planningSkill, request: 'r'.repeat(4000), plan: { spec: { scope: ['p'.repeat(6400)] } },
    clarification: { id: 'run-q1', answer: 'x'.repeat(4000) }, candidate
  })
  const original = JSON.stringify(value)
  const [{ text: summary }, { text }] = status.output.render({}, value)
  assert.ok(original.length > 8192)
  assert.ok([...summary, ...text].length <= 8192)
  assert.match(summary, /Current worktree could not be matched to this candidate/)
  const data = JSON.parse(text)
  assert.deepEqual(data.run, value.run)
  assert.deepEqual(data.question, question)
  assert.deepEqual(data.blocker, value.blocker)
  assert.deepEqual(data.planningSkill, planningSkill)
  assert.equal(data.owner, value.owner)
  assert.equal(data.matches, false)
  assert.deepEqual(data.candidate.check, check)
  assert.deepEqual(data.candidate.review, { ...review, evidenceCount: 1, findingCount: 0 })
  assert.deepEqual(data.candidate.files, candidate.files)
  assert.equal(data.candidate.fileCount, 1)
  assert.deepEqual(data.omitted, ['request', 'plan', 'clarification', 'candidate.summary'])
  assert.equal(JSON.stringify(value), original)
})

test('acceptance summaries distinguish missing receipts and runs owned by another session', () => {
  const ctx = context()
  apply(ctx)
  const status = ctx.registered.get('factory_status')
  const run = { id: 'run', stage: 'blocked' }
  const [{ text }] = status.output.render({}, {
    ok: true, owner: true, run, blocker: { stage: 'check', code: 'TIMEOUT' }, command: 'npm test', candidate: null
  })
  assert.match(text, /Blocked at check \(TIMEOUT\)/)
  assert.match(text, /Project check: no recorded result/)
  assert.match(text, /Independent review: no recorded result/)
  assert.doesNotMatch(text, /npm test/)

  const [{ text: other }] = status.output.render({}, { ok: true, owner: false, run })
  assert.match(other, /Run ID: run/)
  assert.match(other, /Acceptance evidence is available in the original session/)
  assert.doesNotMatch(other, /no recorded result/)
})

test('large evidence and paths are reduced explicitly while criterion decisions and check receipts remain', () => {
  const ctx = context()
  apply(ctx)
  const status = ctx.registered.get('factory_status')
  const fingerprint = digest('worktree')
  const files = Array.from({ length: limits.maxFiles }, (_, i) => ({
    path: `file-${i}/` + '"'.repeat(255) + '/' + 'a'.repeat(220) + '.js',
    digest: digest(String(i)), executable: false
  }))
  const evidence = Array.from({ length: 24 }, (_, i) => ({
    id: 'C' + i, satisfied: i < 23, reason: '🧩'.repeat(500)
  }))
  const findings = ['Regression remains. ' + '"'.repeat(800)]
  const check = { exitCode: 0, command: 'npm test', fingerprint, durationMs: 123, hints: [] }
  const value = {
    ok: true, owner: true, run: { id: 'run', revision: 3, stage: 'repair', rounds: 1 },
    candidate: {
      round: 1, writer: digest('writer'), fingerprint, files, summary: 'x'.repeat(2000), check,
      review: { verdict: 'changes', reviewer: digest('reviewer'), fingerprint, evidence, findings }
    }
  }
  const original = JSON.stringify(value)
  const [{ text }] = status.output.render({}, value)
  assert.ok(text.length <= 8192)
  const { candidate, omitted } = JSON.parse(text)
  assert.equal(candidate.fingerprint, fingerprint)
  assert.deepEqual(candidate.check, check)
  assert.equal(candidate.review.verdict, 'changes')
  assert.deepEqual(candidate.review.evidence.map(({ id, satisfied }) => ({ id, satisfied })),
    evidence.map(({ id, satisfied }) => ({ id, satisfied })))
  assert.equal(candidate.review.evidenceCount, evidence.length)
  assert.equal(candidate.review.findingCount, findings.length)
  assert.match(candidate.review.findings[0], /^Regression remains\./)
  assert.ok(candidate.files.length > 0 && candidate.files.length < files.length)
  assert.equal(candidate.fileCount, files.length)
  assert.ok(candidate.files.every(({ path }) => files.some(file => path === file.path)))
  for (const field of ['candidate.files.paths', 'candidate.files.metadata',
    'candidate.review.evidence.reason', 'candidate.review.findings']) assert.ok(omitted.includes(field), field)
  assert.equal(JSON.stringify(value), original)
})

test('review requires contiguous pages from every file and a later model response for submission', async () => {
  const { ctx, host, names } = fixture()
  const tool = registeredDiff()
  const agent = child('review')
  const first = { agent }, last = { agent }, submission = { agent }
  const submit = toolStep => ({ agent, name: 'structured_output', arguments: review, toolStep })
  const page = (toolStep, path, offset, next) => {
    const exec = { agent, name: 'factory_diff', arguments: { path, offset }, toolStep }
    assert.equal(ctx.guard(exec), undefined)
    const value = Object.freeze({ path, offset, next, text: 'diff' })
    const content = tool.output.render(exec, value)
    assert.deepEqual(JSON.parse(content[0].text.split('\n', 1)[0]), { path, offset, next })
    ctx.result(exec, { isError: false, value, content })
  }
  ctx.subagents.startActivation = async options => {
    assert.equal(options.maxDepth, 1)
    assert.equal(options.delivery, 'caller')
    assert.equal(options.provider, 'spawn')
    assert.equal(options.outputSchema, outputs.review)
    assert.doesNotMatch(options.prompt[0].text, /writer claim|prior opinion/)
    assert.match(ctx.guard(submit(first)), /every candidate/)
    page(first, 'sum.js', limits.diffPage, null)
    page(first, 'sum.js', 0, limits.diffPage)
    page(first, 'sum.test.js', 0, null)
    assert.match(ctx.guard(submit(last)), /every candidate/)
    page(last, 'sum.js', limits.diffPage, null)
    assert.match(ctx.guard(submit(last)), /next model response/)
    assert.ok(ctx.guard(submit(undefined)))
    assert.ok(ctx.guard(submit({ agent: child('other') })))
    assert.equal(ctx.guard(submit(submission)), undefined)
    ctx.result(submit(submission), { isError: false, value: { recorded: true }, concludesTurn: true })
    return { childId: options.childId, result: { stopReason: 'completed', structured: review }, dispose() {} }
  }
  const result = await host.delegate(task('review'))
  assert.deepEqual(result, {
    child: digest('review'), output: review, inspected: new Set(['sum.js', 'sum.test.js']), readPaths: new Set()
  })
  assert.deepEqual(names(agent), [])
})

test('review cannot claim success without a proven final tool result from a later response', async () => {
  for (const fault of ['same step', 'missing step', 'missing diff step', 'missing output', 'failed output', 'mismatched output']) {
    const { ctx, host } = fixture()
    const agent = child('review')
    const step = { agent }
    ctx.subagents.startActivation = async options => {
      for (const path of ['sum.js', 'sum.test.js']) {
        const exec = { agent, name: 'factory_diff', arguments: { path }, toolStep: fault === 'missing diff step' ? undefined : step }
        ctx.result(exec, { isError: false, value: { path, offset: 0, next: null, text: 'diff' } })
      }
      if (fault !== 'missing output') {
        const toolStep = fault === 'missing step' ? undefined : fault === 'same step' ? step : { agent }
        const args = fault === 'mismatched output' ? { ...review, findings: ['defect'] } : review
        ctx.result({ agent, name: 'structured_output', arguments: args, toolStep },
          { isError: fault === 'failed output', value: { recorded: true }, concludesTurn: true })
      }
      return { childId: options.childId, result: { stopReason: 'completed', structured: review }, dispose() {} }
    }
    await assert.rejects(host.delegate(task('review')), { code: 'REVIEW_INCOMPLETE' }, fault)
  }
})

test('denied counts only Factory permission and review gate refusals, once per tool call', () => {
  const { ctx, scope } = fixture()
  const agent = child('review')
  const stats = { denied: 0 }
  scope.bind('review', { stage: 'review', parent: 'main', root, view, signal, stats })
  const denied = [
    { name: 'read', arguments: { file_path: '../private' } },
    { name: 'write', arguments: { file_path: 'sum.js' } },
    { name: 'structured_output', arguments: review, toolStep: { agent } }
  ]
  for (const call of denied) {
    const exec = { agent, ...call }
    assert.ok(ctx.guard(exec))
    ctx.result(exec, { isError: true })
  }
  ctx.result({ agent, name: 'bash' }, { isError: true })
  ctx.result({ agent, name: 'factory_diff' }, { isError: false, value: { ok: false, code: 'UNSAFE_PATH' } })
  ctx.result({ agent, name: 'read' }, { isError: true })
  ctx.result({ agent, name: 'structured_output' }, { isError: true })
  assert.equal(stats.denied, 5)
})

test('the probe and final check both reject incomplete receipts, as does the workflow gate', async () => {
  const snapshot = { fingerprint: 'current' }
  const run = { ...snapshot, pending: {}, candidates: [snapshot], stage: 'check', command: 'npm test' }
  const faults = [
    [r => { delete r.timedOut }, 'SANDBOX'],
    [r => { delete r.aborted }, 'SANDBOX'],
    [r => { r.timedOut = 0 }, 'SANDBOX'],
    [r => { r.aborted = null }, 'SANDBOX'],
    [r => { r.timedOut = true }, 'TIMEOUT'],
    [r => { r.aborted = true }, 'CANCELLED'],
    [r => { r.signal = 'SIGTERM' }, 'HOST_FAILURE'],
    [r => { r.exitCode = null }, 'HOST_FAILURE'],
    [r => { r.exitCode = Number.MAX_SAFE_INTEGER + 1 }, 'HOST_FAILURE'],
    [r => { delete r.sandbox }, 'SANDBOX'],
    [r => { delete r.sandbox.denied }, 'SANDBOX'],
    [r => { r.sandbox.enforcement = 'partial' }, 'SANDBOX'],
    [r => { r.sandbox.mode = 'danger-full-access' }, 'SANDBOX'],
    [r => { r.sandbox.denied = true }, 'SANDBOX'],
    ...[true, 0, null, '', undefined].map(value => [r => { r.sandbox.runnerFailed = value }, 'SANDBOX'])
  ]
  for (const [mutate, code] of faults) {
    const bad = checked()
    mutate(bad)
    assert.throws(() => decide(run, bad, snapshot, 1), { code })
    for (const failedCall of [1, 2]) {
      const { ctx, host } = fixture()
      const commands = []
      ctx.shell.execute = ({ command }) => {
        commands.push(command)
        return { result: () => commands.length === failedCall ? bad : checked() }
      }
      await assert.rejects(host.check(run.command, signal), { code })
      assert.deepEqual(commands, [':', run.command].slice(0, failedCall))
    }
  }
  const { ctx, host } = fixture()
  const calls = []
  ctx.shell.execute = spec => {
    calls.push(spec.command)
    return { result: () => checked(1) }
  }
  await assert.rejects(host.check(run.command, signal), { code: 'SANDBOX' })
  await assert.rejects(host.check('sh other', signal), { code: 'CHECK_MISSING' })
  assert.deepEqual(calls, [':'])
})

test('only allowlisted executor exceptions map to SANDBOX and all shell errors stay private', async () => {
  for (const [code, expected] of [
    ['SANDBOX_UNAVAILABLE', 'SANDBOX'], ['SANDBOX_PREPARATION_FAILED', 'SANDBOX'],
    ['SANDBOX_INVALID_TEMP_ROOT', 'SANDBOX'], ['SANDBOX_INVALID_ROOT', 'SANDBOX'],
    ['SANDBOX_DENIED', 'SANDBOX'], ['SANDBOX_UNKNOWN', 'HOST_FAILURE'], [undefined, 'HOST_FAILURE']
  ]) {
    for (const point of ['resolve', 'execute', 'result']) {
      const { ctx, host } = fixture()
      const fail = () => { throw Object.assign(Error('private diagnostic'), { code }) }
      const commands = []
      ctx.shell.resolve = spec => {
        commands.push(spec.command)
        return point === 'resolve' ? fail() : spec
      }
      ctx.shell.execute = async () => point === 'execute' ? fail() : { result: async () => fail() }
      await assert.rejects(host.check('npm test', signal), e => {
        assert.equal(e.code, expected)
        assert.doesNotMatch(e.message, /private diagnostic/)
        assert.equal(e.cause, undefined)
        return true
      })
      assert.deepEqual(commands, [':'])
    }
  }
})

test('check narrows workspace permissions, forwards cancellation and returns only fixed failure hints', async () => {
  const { ctx, host } = fixture()
  const calls = []
  ctx.shell.execute = spec => {
    calls.push(spec)
    const result = checked(spec.command === ':' ? 0 : 1)
    result.sandbox.runnerFailed = false
    result.stderr = { text: 'AssertionError: private fixture details' }
    return { result: () => result }
  }
  const receipt = await host.check('npm test', signal)
  assert.equal(receipt.exitCode, 1)
  assert.deepEqual(receipt.hints, ['assertion'])
  assert.doesNotMatch(JSON.stringify(receipt), /private/)
  assert.deepEqual(calls.map(spec => spec.command), [':', 'npm test'])
  for (const spec of calls) {
    assert.equal(spec.workdir, root)
    assert.equal(spec.signal, signal)
    assert.equal(spec.onExpiry, 'kill')
    assert.deepEqual(spec.sandboxPolicy, { mode: 'workspace-write', workspaceRoot: root, sessionId: 'main' })
  }
  const abort = new AbortController()
  ctx.shell.execute = () => ({ result: () => { abort.abort(); return checked() } })
  await assert.rejects(host.check('npm test', abort.signal), { code: 'CANCELLED' })
})

test('a successful role result cannot bypass failed disposal, and failed activations release the binding', async () => {
  for (const [fault, code] of [
    ['dispose', 'CLEANUP_FAILED'], ['childId', 'BAD_RESULT'], ['text only', 'BAD_RESULT'],
    ['stop', 'HOST_FAILURE'], ['aborted', 'CANCELLED']
  ]) {
    const { host, ctx, names } = fixture()
    const agent = child('product')
    let disposals = 0
    ctx.subagents.startActivation = async () => ({
      childId: fault === 'childId' ? 'other' : 'product',
      result: {
        stopReason: fault === 'aborted' ? 'aborted' : fault === 'stop' ? 'error' : 'completed',
        structured: fault === 'text only' ? undefined : plan
      },
      async dispose() {
        disposals++
        assert.ok(names(agent).length)
        if (fault === 'dispose') throw Error('private teardown diagnostic')
      }
    })
    await assert.rejects(host.delegate(task('product')), { code })
    assert.equal(disposals, 1)
    assert.deepEqual(names(agent), [])
  }
  const { host, ctx, names } = fixture()
  ctx.subagents.startActivation = async () => { throw Error('startup failure') }
  await assert.rejects(host.delegate(task('product')))
  assert.deepEqual(names(child('product')), [])
})

test('cancellation during startup or execution disposes once and waits for both result and teardown', async () => {
  for (const when of ['starting', 'running']) {
    const { host, ctx, names } = fixture()
    const abort = new AbortController()
    const starting = Promise.withResolvers(), running = Promise.withResolvers(), disposed = Promise.withResolvers()
    const result = Promise.withResolvers(), teardown = Promise.withResolvers()
    let disposals = 0
    ctx.subagents.startActivation = options => {
      assert.equal(options.signal, abort.signal)
      return starting.promise
    }
    const job = host.delegate(task('build', abort.signal))
    const rejected = assert.rejects(job, { code: 'CANCELLED' })
    assert.ok(names(child('build')).includes('write'))
    if (when === 'starting') abort.abort()
    starting.resolve({
      childId: 'build',
      get result() { running.resolve(); return result.promise },
      dispose() { disposals++; disposed.resolve(); return teardown.promise }
    })
    await running.promise
    if (when === 'running') abort.abort()
    await disposed.promise
    assert.deepEqual(names(child('build')), [])
    const complete = () => result.resolve({ stopReason: 'completed', structured: { summary: 'done' } })
    if (when === 'running') teardown.resolve()
    else complete()
    const pending = await Promise.race([job.then(() => false, () => false), new Promise(resolve => setImmediate(resolve, true))])
    assert.equal(pending, true)
    if (when === 'running') complete()
    else teardown.resolve()
    await rejected
    assert.equal(disposals, 1)
  }
})

test('design review requires all impact reads and a bound submission from a later model response', async () => {
  for (const fault of [null, 'same step', 'missing read step', 'failed read', 'wrong path', 'missing submission', 'mismatched output']) {
    const { ctx, host } = fixture()
    const agent = child('design_review')
    const request = task('design_review')
    const sources = ['sum.js', 'sum.test.js']
    request.run.designs = [{ plan: { ...design, impacts: sources.map(source => ({ ...design.impacts[0], source })) } }]
    request.view = { allow(path) { assert.ok(sources.includes(path)) } }
    const last = { agent }
    const submit = toolStep => ({ agent, name: 'structured_output', arguments: designReview, toolStep })
    ctx.subagents.startActivation = async options => {
      for (const path of sources) {
        if (!fault) assert.match(ctx.guard(submit({ agent })), /impact source/)
        const toolStep = path === 'sum.js' ? { agent } : fault === 'missing read step' ? undefined : last
        const read = { agent, name: 'read', arguments: { file_path: path }, toolStep }
        if (!fault) assert.equal(ctx.guard(read), undefined)
        const value = { path: root + '/' + path, offset: 1, lines: [{ number: 1, text: 'source' }], totalLines: 1 }
        if (fault === 'wrong path') value.path = root + '/other.js'
        ctx.result(read, { value, isError: fault === 'failed read' })
      }
      const exec = submit(fault === 'same step' ? last : { agent })
      if (!fault) {
        assert.match(ctx.guard(submit(last)), /next model response/)
        assert.ok(ctx.guard(submit(undefined)))
        assert.ok(ctx.guard(submit({ agent: child('other') })))
        assert.equal(ctx.guard(exec), undefined)
      }
      if (fault !== 'missing submission') {
        ctx.result(exec, { isError: false, value: { recorded: true }, concludesTurn: true })
      }
      const structured = fault === 'mismatched output' ? { ...designReview, findings: ['different'] } : designReview
      return { childId: options.childId, result: { stopReason: 'completed', structured }, dispose() {} }
    }
    if (fault) await assert.rejects(host.delegate(request), { code: 'REVIEW_INCOMPLETE' }, fault)
    else assert.deepEqual((await host.delegate(request)).readPaths, new Set(sources))
  }
})
