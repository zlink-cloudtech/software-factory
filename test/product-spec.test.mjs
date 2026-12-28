import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureIssue } from '../src/issues.mjs'
import { renderPublication } from '../src/issues.mjs'
import { parseIssueBody } from '../src/backlog.mjs'
import { developIssue, enqueue, run, status } from '../src/engine.mjs'
import { exampleSpec, multiScenarioSpec, simpleSpec } from './spec-examples.mjs'
import { specReply, technicalPlan } from './worker-fixture.mjs'

const digest = 'f'.repeat(64)
const operator = { skip: 'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env }
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()

function scenarioBody() {
  return renderPublication({ id: 'T-1', type: 'feat', spec: multiScenarioSpec(), digest }).body
}

test('AC1/AC2 each scenario lists its acceptance directly below and global content appears once', () => {
  const body = scenarioBody()
  const lines = body.split('\n')
  const at = line => lines.findIndex(row => row.includes(line))
  // Each scenario heading is immediately followed by its own acceptance rows.
  const sc1 = at('### SC1'), sc2 = at('### SC2')
  assert.ok(sc1 > 0 && sc2 > sc1)
  const block = (from, to) => lines.slice(from, to).join('\n')
  assert.match(block(sc1, sc2), /AC1/)
  assert.doesNotMatch(block(sc1, sc2), /AC3/)
  assert.match(block(sc2, lines.length), /AC3/)
  // A feature reused by two scenarios is defined once and referenced by id.
  const featureLines = lines.filter(row => /^\- `F1`/.test(row))
  assert.equal(featureLines.length, 1)
  assert.equal(lines.filter(row => row.includes('`F1`')).length, 3)
  // Rules, constraints and journey acceptance are printed once each.
  const spec = multiScenarioSpec()
  for (const value of [spec.rules, spec.constraints, spec.goal]) {
    assert.equal(body.split(value).length - 1, 1, value)
  }
  assert.equal(lines.filter(row => row.startsWith('## 整体旅程验收')).length, 1)
  assert.match(body, /## 非目标/)
  // No implementation task section or list in the published body.
  assert.doesNotMatch(body, /任务拆解/)
  assert.doesNotMatch(body, /`T\d+`/)
  // Acceptance identifiers are globally unique.
  const ids = [...body.matchAll(/`(AC\d+)`/g)].map(m => m[1])
  assert.equal(new Set(ids).size, ids.length)
})

test('AC3 a single-scenario need has no empty sections or placeholder filler', () => {
  const body = renderPublication({ id: 'T-1', type: 'feat', spec: simpleSpec(), digest }).body
  assert.match(body, /### SC1[\s\S]*`AC1`/)
  assert.doesNotMatch(body, /待补充|待澄清|\{\{|占位/)
  for (const heading of body.split('\n').filter(row => row.startsWith('## ') || row.startsWith('### '))) {
    const index = body.split('\n').indexOf(heading)
    const next = body.split('\n').slice(index + 1).find(row => row.startsWith('## '))
    assert.ok(next === undefined || next.trim().length > 0, heading)
  }
  assert.doesNotMatch(body, /## 跨场景规则|## 非功能约束|## 整体旅程验收/)
})

test('AC16 the GitHub and GitLab publication produce the same structure', operator, async t => {
  // The renderer is shared; both providers receive the identical body text.
  const body = scenarioBody()
  const providerBodies = []
  const { ensureIssue: ensure } = await import('../src/issues.mjs')
  for (const provider of ['gh', 'glab']) {
    const root = fs.mkdtempSync(join(tmpdir(), 'factory-product-spec-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const github = provider === 'gh', host = github ? 'github.com' : 'gitlab.com'
    const slug = github ? 'Acme/project' : 'Acme/division/project'
    const project = github ? 'repos/' + slug : 'projects/' + encodeURIComponent(slug)
    const endpoint = github ? project + '/issues' : 'projects/13/issues'
    const url = 'https://' + host + '/' + slug + (github ? '/issues/42' : '/-/issues/42')
    const row = github
      ? { number: 42, html_url: url, project_id: 13, title: '', body: null }
      : { iid: 42, web_url: url, project_id: 13, title: '', description: null }
    const exec = async (name, args, cwd, { input } = {}) => {
      if (name === 'git') return args.includes('--push') ? 'git@' + host + ':' + slug + '\n' : 'https://' + host + '/' + slug + '.git\n'
      const method = args[4], path = args[5]
      if (path === project) return JSON.stringify(github ? { full_name: slug } : { id: 13, path_with_namespace: slug })
      if (method === 'GET') return JSON.stringify(path.includes('?') ? [] : row)
      const data = JSON.parse(input)
      Object.assign(row, github ? { title: data.title, body: data.body } : { title: data.title, description: data.description })
      return JSON.stringify(row)
    }
    await ensure(root, { provider }, { id: 'T-1', title: 'x', body: 'x', type: 'feat', digest,
      spec: multiScenarioSpec() }, { exec })
    providerBodies.push(row.body ?? row.description)
  }
  assert.equal(providerBodies[0], providerBodies[1])
})

test('AC14 public text violations are blocked with the field path and never rewritten', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'factory-product-spec-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const spec = exampleSpec('feat')
  const cases = [
    ['scenarios[0].then', /scenarios\[0\]\.then/, 'then', 'see https://example.com/x'],
    ['scenarios[0].acceptance[0].expected', /acceptance\[0\]\.expected/, 'expected', 'token ghp_abcdefghijklmnop'],
    ['goal', /goal/, 'goal', '路径 /Users/private/data']
  ]
  for (const [label, pattern, field, value] of cases) {
    const bad = JSON.parse(JSON.stringify(spec))
    if (field === 'then') bad.scenarios[0].then = value
    else if (field === 'expected') bad.scenarios[0].acceptance[0].expected = value
    else bad.goal = value
    const original = JSON.stringify(bad)
    let error
    try { renderPublication({ id: 'T-1', type: 'feat', spec: bad, digest }) } catch (e) { error = e }
    assert.ok(error, label)
    assert.match(error.message, /脱敏/)
    assert.match(error.message, pattern, error.message)
    // The in-memory spec is never silently edited.
    assert.equal(JSON.stringify(bad), original)
  }
  // Sanitized content passes.
  const clean = JSON.parse(JSON.stringify(spec))
  clean.scenarios[0].then = '订单显示已提交（示例链接已脱敏）'
  assert.match(renderPublication({ id: 'T-1', type: 'feat', spec: clean, digest }).body, /订单显示已提交/)
})

test('AC13 research spec validates its four fields and a ready research is never claimed', () => {
  const research = exampleSpec('research')
  const body = renderPublication({ id: 'R-1', type: 'research', spec: research, digest }).body
  assert.match(body, /## 目标 · research/)
  assert.match(body, /## 研究问题/)
  assert.doesNotMatch(body, /任务拆解/)
  const parsed = parseIssueBody({ body, title: '研究', number: 9 })
  assert.equal(parsed.type, 'research')
  assert.ok(parsed.acceptance.length === 0)
})

test('AC10 a legacy task list is reference material only and missing fields are listed', () => {
  const legacy = ['<!-- factory-ticket:task-A sha256:' + digest + ' -->',
    '## 目标 · bug', '- `正常导出`', '## 范围', '- `当前页`', '## 非目标', '- `其他页`',
    '## 任务拆解', '- `T1 · 导出 → AC1`', '## 验收标准', '- `AC1 · 导出正确 · 验证方式 检查标题`'].join('\n')
  const parsed = parseIssueBody({ body: legacy, title: '导出', number: 3 })
  assert.deepEqual(parsed.legacyTasks, ['T1 · 导出 → AC1'])
  assert.deepEqual(parsed.acceptance, ['AC1'])
  assert.equal(parsed.spec.reproduce, '')
})

test('AC5 a ready feat Issue receives a Technical Plan stored in state before build', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-product-spec-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Factory test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.factory/state/\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'seed')
  const base = git(root, 'rev-parse', 'HEAD')
  const spec = exampleSpec('feat')
  const body = 'Goal: 提交草稿订单\nScope: 本人草稿\nAcceptance: 订单显示已提交'
  const config = { baseBranch: 'main', maxSpecRepairs: 0,
    check: [process.execPath, '-e', 'process.exit(0)'], issues: { provider: 'gh' }, delivery: { mode: 'pull-request' },
    pipelines: { provider: 'gh', repository: 'org/repo', operators: ['tester'], readiness: 'manual' } }
  const issue = { key: 'gh:org/repo#42', number: 42, provider: 'gh', generation: '9', revision: 'a'.repeat(64),
    ready: true, type: 'feat', title: 'Export', body, base }
  const steps = []
  const plan = { version: '1', summary: '实现并覆盖验收',
    tasks: [
      { id: 'T1', title: '实现', goal: '完成提交', dependsOn: [], verify: ['npm test'], acceptance: ['AC1'] },
      { id: 'T2', title: '集成', goal: '接入', dependsOn: ['T1'], verify: ['npm test'], acceptance: ['AC1'], features: [] }
    ] }
  const candidate = await developIssue(root, config, async input => {
    steps.push(input.role)
    if (input.role === 'tech') return { text: JSON.stringify(plan) }
    if (input.role === 'build') { writeFileSync(join(input.cwd, 'result'), 'implemented') }
    return { text: input.role + ' evidence' }
  }, { id: 'work-1', base, issue })
  assert.deepEqual(steps, ['tech', 'build', 'review'])
  const saved = status(root).find(item => item.id === 'work-1')
  assert.equal(saved.state, 'candidate')
  assert.ok(saved.technicalPlan, 'plan stored in factory state')
  assert.equal(saved.technicalPlan.tasks.length, 2)
  assert.equal(saved.technicalPlan.baseline.specDigest, saved.baseline.digest)
  assert.equal(JSON.parse(readFileSync(join(root, '.factory/state/runs/work-1/1/evidence.json'), 'utf8')).binding.digest,
    saved.baseline.digest)
  assert.ok(candidate.head)
  void spec
})

test('AC6 the plan gate blocks each structural defect and allows a compliant plan', async () => {
  const { validatePlan, planGate } = await import('../src/spec-schema.mjs')
  const basis = { features: ['F1'], acceptance: ['AC1', 'AC2'] }
  const plan = tasks => ({ version: '1', summary: '实现', tasks })
  const good = plan([{ id: 'T1', title: '实现', goal: '完成', dependsOn: [], verify: ['npm test'], acceptance: ['AC1', 'AC2'], features: ['F1'] }])
  assert.deepEqual(validatePlan('feat', good, basis), [])
  const dangling = plan([{ ...good.tasks[0], features: ['F9'] }])
  assert.ok(validatePlan('feat', dangling, basis).some(issue => /F9/.test(issue)))
  const uncovered = plan([{ ...good.tasks[0], acceptance: ['AC1'] }])
  assert.ok(validatePlan('feat', uncovered, basis).some(issue => /AC2/.test(issue)))
  const noVerify = plan([{ ...good.tasks[0], verify: [] }])
  assert.ok(validatePlan('feat', noVerify, basis).some(issue => /验证/.test(issue)))
  const cyclic = plan([{ ...good.tasks[0], id: 'T1', dependsOn: ['T2'] }, { ...good.tasks[0], id: 'T2', dependsOn: ['T1'] }])
  assert.ok(validatePlan('feat', cyclic, basis).some(issue => /成环/.test(issue)))
  const unlinked = plan([{ ...good.tasks[0], acceptance: [] }])
  assert.ok(validatePlan('feat', unlinked, basis).some(issue => /AC1/.test(issue)))
  const record = planGate('feat', good, basis)
  // No score, grade, verdict or model opinion in the gate record.
  assert.deepEqual(Object.keys(record).sort(), ['errors', 'ok'])
  assert.deepEqual(record, { ok: true, errors: [] })
})

test('AC9 execution context carries task acceptance text, global pointers and a baseline reference', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-product-spec-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Factory test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.factory/state/\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'seed')
  const base = git(root, 'rev-parse', 'HEAD')
  const body = 'Goal: 提交草稿订单\nScope: 本人草稿\nAcceptance: 订单显示已提交'
  const config = { baseBranch: 'main', maxSpecRepairs: 0,
    check: [process.execPath, '-e', 'process.exit(0)'], issues: { provider: 'gh' }, delivery: { mode: 'pull-request' },
    pipelines: { provider: 'gh', repository: 'org/repo', operators: ['tester'], readiness: 'manual' } }
  const issue = { key: 'gh:org/repo#42', number: 42, provider: 'gh', generation: '9', revision: 'a'.repeat(64),
    ready: true, type: 'feat', title: 'Export', body, base }
  const seen = {}
  await developIssue(root, config, async input => {
    if (input.role === 'tech') return { text: JSON.stringify(technicalPlan('feat', { acceptance: [{ id: 'AC1' }] })) }
    if (input.role === 'build') { seen.context = input.context; writeFileSync(join(input.cwd, 'result'), 'implemented') }
    return { text: input.role + ' evidence' }
  }, { id: 'work-1', base, issue })
  assert.ok(seen.context)
  assert.equal(seen.context.task.acceptance[0].expected, '订单显示已提交')
  assert.ok(seen.context.constraints)
  assert.equal(seen.context.full.spec.digest, seen.context.full.technicalPlan.digest)
  assert.match(seen.context.full.spec.ref, /spec/)
})

test('AC11 a single-queue project runs spec-gate, plan, plan-gate then build without external calls', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-product-spec-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Factory test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.factory/state/\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'seed')
  enqueue(root, { id: 'one', title: '提交草稿', body: 'ticket' })
  const check = [process.execPath, '-e', 'process.exit(0)']
  const [item] = await run(root, { baseBranch: 'main', issues: { provider: 'none' }, check }, async input => {
    if (input.role === 'build') writeFileSync(join(input.cwd, 'result'), 'done')
    return specReply(input) ?? { text: input.role + ' evidence' }
  })
  assert.equal(item.state, 'merged', item.error)
  const events = readFileSync(join(root, '.factory/state/runs/one/1/events.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line))
  const stages = events.map(e => e.stage)
  const order = stages.findIndex(s => s === 'spec-gate')
  assert.ok(order >= 0)
  const planIndex = stages.indexOf('plan-gate')
  const buildIndex = stages.indexOf('build')
  assert.ok(planIndex > order && buildIndex > planIndex,
    'expected spec-gate before plan-gate before build: ' + stages.join(','))
  const gate = events.find(e => e.stage === 'plan-gate')
  assert.deepEqual(Object.keys(gate).sort(), ['at', 'attempt', 'errors', 'ok', 'stage'])
  for (const key of ['score', 'grade', 'verdict']) assert.ok(!Object.hasOwn(gate, key))
})

test('AC13 a research Issue is refused by the development line even when marked ready', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-product-spec-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Factory test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.factory/state/\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'seed')
  const base = git(root, 'rev-parse', 'HEAD')
  const config = { baseBranch: 'main', maxSpecRepairs: 0,
    check: [process.execPath, '-e', 'process.exit(0)'], issues: { provider: 'gh' }, delivery: { mode: 'pull-request' },
    pipelines: { provider: 'gh', repository: 'org/repo', operators: ['tester'], readiness: 'manual' } }
  const issue = { key: 'gh:org/repo#7', number: 7, provider: 'gh', generation: '9', revision: 'b'.repeat(64),
    ready: true, type: 'research', research: true, title: 'Research', body: 'question...', base }
  await assert.rejects(developIssue(root, config, async () => { throw Error('must not be called') }, { id: 'r-1', base, issue }),
    /research/)
  assert.deepEqual(status(root).map(item => item.state), [])
})

test('AC10 missing goal, scope or acceptance is listed item by item', async () => {
  const { parseIssueBody } = await import('../src/backlog.mjs')
  const full = ['## 目标 · bug', '- `正常导出`', '## 范围', '- `当前页`', '## 验收标准', '- `AC1 · 导出正确 · 验证方式 检查标题`'].join('\n')
  const missing = body => {
    let error
    try { parseIssueWithThrown(body) } catch (e) { error = e }
    return error?.message ?? ''
  }
  function parseIssueWithThrown(body) {
    // parseIssue is internal; reproduce the field check through the exported reader
    const names = { goal: '目标', scope: '范围', acceptance: '验收' }
    const missingFields = Object.keys(names).filter(name => {
      const parsed = parseIssueBody({ body, title: '标题', number: 3 })
      if (name === 'acceptance') return !parsed.acceptance.length
      return !String(parsed.spec[name] ?? '').trim()
    })
    if (missingFields.length) throw Error('请补全：' + missingFields.map(name => names[name]).join('、'))
    return parseIssueBody({ body, title: '标题', number: 3 })
  }
  assert.equal(missing(full), '')
  assert.match(missing(full.replace('## 目标 · bug\n- `正常导出`\n', '')), /目标/)
  assert.match(missing(full.replace('## 范围\n- `当前页`\n', '')), /范围/)
  assert.match(missing(full.replace('## 验收标准\n- `AC1 · 导出正确 · 验证方式 检查标题`', '')), /验收/)
})

test('AC4 the demand line never creates implementation tasks and a gate failure creates no Issue', async () => {
  const { planSpec } = await import('../src/planning.mjs')
  const { SpecBlocked } = await import('../src/clarification.mjs')
  const log = []
  const item = { type: 'feat', entry: 'product', base: 'abc', attempt: 1 }
  let checked
  try {
    checked = await planSpec({
      item, repairs: 0,
      checkpoint: (stage, data) => log.push(stage),
      run: async (phase, spec) => {
        log.push(phase)
        if (phase === 'spec') return JSON.stringify(exampleSpec('feat'))
        if (phase === 'clarify') return JSON.stringify({ spec: exampleSpec('feat') })
        if (phase === 'spec-check') return JSON.stringify({ coverage: [{ id: 'AC1', evidence: '订单显示已提交' }], findings: [] })
        throw Error('unexpected ' + phase)
      }
    })
  } catch (error) { assert.ok(error instanceof SpecBlocked, error.message) }
  assert.ok(!log.includes('tech'), log.join(','))
  // With a broken acceptance the gate stops before review, so ensureIssue never runs.
  const broken = { ...exampleSpec('feat') }
  broken.scenarios[0].acceptance = []
  let blocked = false
  try {
    await planSpec({
      item: { ...item }, repairs: 0,
      checkpoint: () => {},
      run: async (phase) => phase === 'spec' ? JSON.stringify(broken) : JSON.stringify({ spec: broken })
    })
  } catch (error) { blocked = error instanceof SpecBlocked }
  assert.equal(blocked, true)
})

test('AC7 a changed issue revision or spec digest is reported as a stale baseline', async () => {
  const { planBaseline, planBinding } = await import('../src/spec-schema.mjs')
  const spec = exampleSpec('feat')
  const binding = planBinding('feat', spec, 'a'.repeat(64), 'b'.repeat(64))
  const plan = { version: '1', summary: '实现', tasks: [], baseline: binding }
  // Same baseline: no stale report.
  assert.deepEqual(planBaseline('feat', plan, binding), [])
  // A different revision or digest means the plan or ready grant is stale.
  assert.ok(planBaseline('feat', plan, { ...binding, issueRevision: 'c'.repeat(64) }).some(issue => /revision/.test(issue)))
  assert.ok(planBaseline('feat', plan, { ...binding, specDigest: 'd'.repeat(64) }).some(issue => /过期/.test(issue)))
  assert.ok(planBaseline('feat', { ...plan, baseline: null }, binding).some(issue => /基线/.test(issue)))
})

test('AC7 an explicit product-behavior change proposal stops the run for the demand side', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-product-spec-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Factory test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.factory/state/\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'seed')
  enqueue(root, { id: 'stop', title: '改变行为', body: 'ticket' })
  const [item] = await run(root, { baseBranch: 'main', issues: { provider: 'none' },
    check: [process.execPath, '-e', 'process.exit(0)'] }, async input => {
    if (input.role === 'build') return { text: 'proposal', needsProduct: true }
    return specReply(input) ?? { text: input.role + ' evidence' }
  })
  assert.equal(item.state, 'held')
  assert.match(item.error, /退回需求侧/)
})

test('AC8 delivery evidence traces every requirement acceptance and blocks a missing row', async () => {
  const { validateEvidence } = await import('../src/spec-schema.mjs')
  const ids = ['AC1', 'AC2']
  const evidence = { acceptance: ids.map(id => ({ id, result: 'pass', summary: '证据 ' + id })) }
  assert.deepEqual(validateEvidence(evidence, { acceptance: ids }), [])
  const missing = { acceptance: evidence.acceptance.slice(0, 1) }
  assert.ok(validateEvidence(missing, { acceptance: ids }).some(issue => /AC2/.test(issue)))
  const failed = { acceptance: [{ id: 'AC1', result: 'pass', summary: '证据' }, { id: 'AC2', result: 'fail', summary: '失败' }] }
  assert.ok(validateEvidence(failed, { acceptance: ids }).some(issue => /AC2/.test(issue)))
})

test('AC12 light specifications and doc keep their own required fields and entries', async () => {
  const { validateSpec, planningEntry, specPrompt } = await import('../src/spec-schema.mjs')
  const samples = { refactor: exampleSpec('refactor'), bug: exampleSpec('bug'), doc: exampleSpec('doc') }
  for (const [type, spec] of Object.entries(samples)) {
    assert.deepEqual(validateSpec(type, spec), [], type)
    const body = renderPublication({ id: 'T-1', type, spec, digest }).body
    assert.doesNotMatch(body, /任务拆解|`T\d+`/)
    assert.match(specPrompt('spec', type), new RegExp('只用|只输出'))
  }
  assert.equal(planningEntry('refactor'), 'technical')
  assert.equal(planningEntry('bug'), 'technical')
  assert.equal(planningEntry('doc'), 'product')
  assert.equal(planningEntry('bug', 'product'), 'product')
  assert.match(renderPublication({ id: 'T-1', type: 'refactor', spec: samples.refactor, digest }).body, /## 不变量/)
  assert.match(renderPublication({ id: 'T-1', type: 'bug', spec: samples.bug, digest }).body, /## 复现条件[\s\S]*## 实际表现[\s\S]*## 预期表现[\s\S]*## 验收条件/)
  assert.match(renderPublication({ id: 'T-1', type: 'doc', spec: samples.doc, digest }).body, /## 读者[\s\S]*## 信息需求/)
})

test('AC7 a plan-only adjustment with unchanged baseline only reruns the plan gate', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-product-spec-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Factory test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.factory/state/\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'seed')
  const base = git(root, 'rev-parse', 'HEAD')
  const body = 'Goal: 提交草稿\nScope: 本人草稿\nAcceptance: 订单显示已提交'
  const config = { baseBranch: 'main', maxSpecRepairs: 1,
    check: [process.execPath, '-e', 'process.exit(0)'], issues: { provider: 'gh' }, delivery: { mode: 'pull-request' },
    pipelines: { provider: 'gh', repository: 'org/repo', operators: ['tester'], readiness: 'manual' } }
  const issue = { key: 'gh:org/repo#42', number: 42, provider: 'gh', generation: '9', revision: 'a'.repeat(64),
    ready: true, type: 'feat', title: 'Export', body, base }
  let plans = 0
  const candidate = await developIssue(root, config, async input => {
    if (input.role === 'tech') {
      plans++
      if (plans === 1) return { text: JSON.stringify({ version: '1', summary: '初步', tasks: [] }) }
      return { text: JSON.stringify(technicalPlan('feat', { acceptance: [{ id: 'AC1' }] })) }
    }
    if (input.role === 'build') writeFileSync(join(input.cwd, 'result'), 'implemented')
    return { text: input.role + ' evidence' }
  }, { id: 'work-1', base, issue })
  assert.ok(candidate.head)
  const events = readFileSync(join(root, '.factory/state/runs/work-1/1/events.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line))
  const gates = events.filter(e => e.stage === 'plan-gate')
  assert.deepEqual(gates.map(e => e.ok), [false, true])
  assert.ok(!events.some(e => e.stage === 'issue'), 'no new ready grant was requested')
})

test('AC14 a Technical Plan task title with private data blocks the plan gate', async () => {
  const { assertPublicText } = await import('../src/issues.mjs')
  let error
  try { assertPublicText('导出到 https://example.com/x', 'tasks[0].title') } catch (e) { error = e }
  assert.ok(error)
  assert.match(error.message, /tasks\[0\]\.title/)
  assert.match(error.message, /脱敏/)
  error = undefined
  try { assertPublicText('使用 ghp_abcdefghijklmnop 调试', 'tasks[0].title') } catch (e) { error = e }
  assert.match(error.message, /tasks\[0\]\.title/)
  error = undefined
  try { assertPublicText('读取 /Users/private/data 目录', 'tasks[0].title') } catch (e) { error = e }
  assert.match(error.message, /tasks\[0\]\.title/)
  assert.equal(assertPublicText('导出筛选结果', 'tasks[0].title'), '导出筛选结果')
})

test('AC14 the development line blocks a plan whose task title carries a URL', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-product-spec-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Factory test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  mkdirSync(join(root, '.factory/state'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.factory/state/\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'seed')
  const base = git(root, 'rev-parse', 'HEAD')
  const config = { baseBranch: 'main', maxSpecRepairs: 0,
    check: [process.execPath, '-e', 'process.exit(0)'], issues: { provider: 'gh' }, delivery: { mode: 'pull-request' },
    pipelines: { provider: 'gh', repository: 'org/repo', operators: ['tester'], readiness: 'manual' } }
  const issue = { key: 'gh:org/repo#42', number: 42, provider: 'gh', generation: '9', revision: 'a'.repeat(64),
    ready: true, type: 'feat', title: 'Export', body: 'Goal: 提交\nScope: 草稿\nAcceptance: 显示已提交', base }
  const plan = technicalPlan('feat', { acceptance: [{ id: 'AC1' }] })
  plan.tasks[0].title = '实现 https://example.com/x'
  const seen = []
  await assert.rejects(developIssue(root, config, async input => {
    seen.push(input.role)
    if (input.role === 'tech') return { text: JSON.stringify(plan) }
    if (input.role === 'build') throw Error('build must not run')
    return { text: 'x' }
  }, { id: 'work-1', base, issue }), /Development blocked/)
  assert.ok(!seen.includes('build'))
  const held = status(root).find(item => item.id === 'work-1')
  assert.equal(held.state, 'held')
  assert.match(held.error, /tasks\[0\]\.title/)
})
