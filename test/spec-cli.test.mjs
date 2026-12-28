import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exampleSpec } from './spec-examples.mjs'

const bin = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))

// Keep a log outside the worktree so a released workspace leaves observable evidence.
const worker = `
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { commandSpecReply } from ${JSON.stringify(new URL('./worker-fixture.mjs', import.meta.url))}
const prompt = fs.readFileSync(0, 'utf8')
const phase = /^FACTORY_SPEC_PHASE=(\\S+)/.exec(prompt)?.[1] ?? process.env.FACTORY_ROLE
const { ticket: { id, entry }, answers, spec, round } = JSON.parse(prompt.split('\\n').find(line => line.startsWith('{"ticket":')))
fs.appendFileSync(process.argv[2], id + ' ' + phase + '\\n')
assert.equal(entry, ['BUG', 'DOC'].includes(id) ? 'technical' : 'product')
const reply = commandSpecReply(prompt)
if (id === 'BUG' && phase === 'clarify') {
  const draft = JSON.parse(spec)
  if (!answers.length) console.log(JSON.stringify({ question: '在哪个入口提交？', options: ['列表', '详情页'] }))
  else if (answers.length === 1) console.log(JSON.stringify({ question: '如何复现？' }))
  else console.log(JSON.stringify({ spec: { ...draft, scope: answers[0].answer, reproduce: answers[1].answer } }))
} else if (id === 'BATCH' && phase === 'clarify') {
  if (!answers.length) console.log(JSON.stringify({ questions: [
    { question: '目标？' }, { question: '范围？', options: ['列表', '详情页'] }, { question: '排除项？' },
    { question: '实际表现？' }, { question: '预期表现？' }
  ] }))
  else if (answers.length === 5) console.log(JSON.stringify({ questions: [{ question: '如何复现？' }] }))
  else {
    const [goal, scope, nonGoals, actual, expected, reproduce] = answers.map(a => a.answer)
    console.log(JSON.stringify({ spec: { ...JSON.parse(spec), goal, scope, nonGoals, actual, expected, reproduce } }))
  }
} else if (phase === 'tech' && process.env.MOCK_CHANGE_GOAL) {
  console.log(JSON.stringify({ ...JSON.parse(reply.text), goal: '改为支持批量下单' }))
} else if (id === 'NO-EVIDENCE' && phase === 'spec-check') console.log('PASS')
else if (reply) console.log(reply.text)
else if (phase === 'build' && process.env.MOCK_NO_CHANGE) console.log('无变更')
else if (phase === 'build') {
  fs.writeFileSync(id + '.txt', spec)
  console.log('已写入验收样本')
} else if (phase === 'review') console.log('已核对样本')
else throw Error(phase)
`

function project(t, { defaultIssues = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-spec-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'project')
  mkdirSync(cwd)
  // No host gh executable, Git credentials or network transport in the test environment.
  symlinkSync(process.env.PATH.split(delimiter).map(path => join(path, 'git')).find(existsSync), join(dir, 'git'))
  const env = { PATH: dir, HOME: dir, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  function cli(args, code = 0, extra = {}) {
    const r = spawnSync(process.execPath, [bin, ...args], {
      cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000
    })
    assert.equal(r.status, code, [args.join(' '), r.error, r.stderr, r.stdout].join('\n'))
    return r
  }
  const json = (...args) => JSON.parse(cli(args).stdout)
  const log = join(dir, 'calls')
  const calls = () => readFileSync(log, 'utf8').trim().split('\n')
  const mock = join(dir, 'worker.mjs')
  writeFileSync(mock, worker)
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  cli(['init'])
  writeFileSync(join(cwd, '.factory/local.json'), JSON.stringify({
    runner: 'command', command: [process.execPath, mock, log], concurrency: 1,
    check: [process.execPath, '--version'],
    ...defaultIssues ? {} : { issues: { provider: 'none' } }
  }))
  git('add', '.factory/config.json', '.gitignore')
  git('commit', '-m', 'init')
  return { cli, json, git, calls, dir, cwd }
}

test('spec template 与 add 按需求类型选择字段，非法类型不入队', t => {
  const { cli, json } = project(t)
  for (const [type, field] of Object.entries({ feat: 'scenarios', bug: 'reproduce', doc: 'audience', refactor: 'invariants' })) {
    const template = json('spec', 'template', type)
    assert.ok(template[field])
    assert.ok(!Object.hasOwn(template, 'tasks'))
    if (type === 'feat') assert.deepEqual(template.scenarios[0].acceptance.map(row => row.id), ['AC1'])
    else assert.deepEqual(template.acceptance.map(row => row.id), ['AC1'])
    const entry = ['feat', 'doc'].includes(type) ? 'product' : 'technical'
    for (const item of [json('add', type, '标题', '正文', '--type', type), json('spec', 'show', type)]) {
      assert.equal(item.type, type)
      assert.equal(item.entry, entry)
    }
  }
  assert.match(cli(['add', 'bad', '标题', '正文', '--type', 'typo'], 1).stderr, /需求类型/)
  assert.match(cli(['add', 'bad', '标题', '正文', '--entry', 'typo'], 1).stderr, /入口/)
  for (const args of [[], ['--type', 'feat']]) {
    assert.match(cli(['add', 'bad', '标题', '正文', ...args, '--entry', 'technical'], 1).stderr, /feat/)
  }
  assert.equal(json('status').length, 4)
})

test('单工位先交付独立工单，跨进程逐题澄清后沿用唯一草稿开发', t => {
  const { cli, json, git, calls } = project(t)
  const show = () => json('spec', 'show', 'BUG')
  const answer = (id, value) => ['spec', 'answer', 'BUG', id, value]
  json('add', 'BUG', '修复草稿状态', '提交后状态未变', '--type', 'bug')
  json('add', 'OTHER', '新增下单命令', '支持提交草稿')
  const first = cli(['run'], 1)
  assert.match(first.stderr, /factory spec show BUG/)
  assert.equal(JSON.parse(first.stdout).find(item => item.id === 'OTHER').state, 'merged')
  const waiting = show()
  assert.equal(waiting.state, 'needs-clarification')
  assert.equal(waiting.pending.question, '在哪个入口提交？')
  assert.deepEqual(waiting.pending.options, ['列表', '详情页'])
  assert.deepEqual(waiting.answers, [])
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1)
  const initial = ['BUG spec', 'BUG clarify', 'OTHER spec', 'OTHER clarify', 'OTHER spec-check', 'OTHER tech', 'OTHER build', 'OTHER review']
  assert.deepEqual(calls(), initial)

  const a = waiting.pending.questionId
  assert.ok(a)
  for (const worker of [{ FACTORY_WORKER: '1' }, { FACTORY_ROLE: 'spec' }, { FACTORY_ROLE: 'tech' }]) {
    assert.match(cli(answer(a, '列表'), 1, worker).stderr, /代答/)
  }
  assert.match(cli(answer(a, '   '), 1).stderr, /非空/)
  cli(['run'], 1)
  assert.deepEqual(show(), waiting)
  assert.deepEqual(calls(), initial)

  assert.equal(json(...answer(a, '详情页')).state, 'queued')
  cli(['run'], 1)
  const next = show()
  assert.equal(next.state, 'needs-clarification')
  assert.equal(next.draft, waiting.draft)
  assert.equal(next.pending.question, '如何复现？')
  assert.deepEqual(next.answers, [{ ...waiting.pending, answer: '详情页' }])
  const b = next.pending.questionId
  assert.ok(b && b !== a)
  assert.match(cli(answer(a, '列表'), 1).stderr, /问题已变更/)
  assert.deepEqual(show(), next)
  assert.deepEqual(calls(), [...initial, 'BUG clarify'])

  const reproduce = '提交草稿后刷新详情页'
  assert.equal(json(...answer(b, reproduce)).state, 'queued')
  json('run')
  const done = show()
  assert.equal(done.state, 'merged')
  assert.equal(done.pending, undefined)
  assert.deepEqual(done.issue, { provider: 'none' })
  assert.ok(!Object.hasOwn(JSON.parse(waiting.draft), 'tasks'))
  const finalSpec = { ...JSON.parse(waiting.draft), scope: '详情页', reproduce }
  assert.deepEqual(JSON.parse(done.spec), finalSpec)
  assert.deepEqual(JSON.parse(git('show', 'HEAD:BUG.txt')), finalSpec)
  assert.deepEqual(calls(), [...initial, 'BUG clarify', 'BUG clarify', 'BUG spec-check', 'BUG tech', 'BUG build', 'BUG review'])
})

test('显式产品入口按批次跨进程续答，第六题后重新扫描才拆解任务', t => {
  const { cli, json, calls, git } = project(t)
  const show = () => json('spec', 'show', 'BATCH')
  const reply = (id, value) => ['spec', 'answer', 'BATCH', id, value]
  const ticket = json('add', 'BATCH', '修复草稿状态', '提交后状态未变', '--type', 'bug', '--entry', 'product')
  assert.equal(ticket.entry, 'product')
  cli(['run'], 1)
  const { draft } = show()
  const questions = ['目标？', '范围？', '排除项？', '实际表现？', '预期表现？', '如何复现？']
  const values = ['修正提交状态', '详情页', '列表页', '状态仍为草稿', '显示已提交', '提交后刷新详情页']
  const answers = []
  for (const [i, question] of questions.entries()) {
    const current = show()
    assert.equal(current.entry, 'product')
    assert.equal(current.state, 'needs-clarification')
    assert.equal(current.draft, draft)
    assert.deepEqual(current.answers, answers)
    assert.equal(current.pending.question, question)
    assert.equal(current.pending.round, i < 5 ? 0 : 1)
    if (i === 1) {
      assert.deepEqual(current.pending.options, ['列表', '详情页'])
      assert.match(cli(reply(answers[0].questionId, '重答'), 1).stderr, /问题已变更/)
      cli(['run'], 1)
      assert.deepEqual(show(), current)
    }
    const result = json(...reply(current.pending.questionId, values[i]))
    assert.equal(result.state, i < 4 ? 'needs-clarification' : 'queued')
    answers.push({ ...current.pending, answer: values[i] })
    if (i === 4) {
      assert.deepEqual(calls(), ['BATCH spec', 'BATCH clarify'])
      cli(['run'], 1)
    }
  }
  assert.equal(new Set(answers.map(a => a.questionId)).size, 6)
  assert.deepEqual(calls(), ['BATCH spec', 'BATCH clarify', 'BATCH clarify'])
  json('run')
  const done = show()
  assert.equal(done.state, 'merged')
  assert.deepEqual(done.answers, answers)
  const [goal, scope, nonGoals, actual, expected, reproduce] = values
  const spec = { ...exampleSpec('bug'), goal, scope, nonGoals, actual, expected, reproduce }
  assert.deepEqual(JSON.parse(done.spec), spec)
  assert.deepEqual(JSON.parse(git('show', 'HEAD:BATCH.txt')), spec)
  assert.deepEqual(calls(), ['BATCH spec', 'BATCH clarify', 'BATCH clarify', 'BATCH clarify',
    'BATCH spec-check', 'BATCH tech', 'BATCH build', 'BATCH review'])
})

test('技术岗不得改写产品目标，重试从技术拆解续跑，文档工单可显式走技术入口', t => {
  const { cli, json, calls, git } = project(t)
  json('add', 'ORDER', '新增下单命令', '支持提交草稿')
  const [held] = JSON.parse(cli(['run'], 1, { MOCK_CHANGE_GOAL: '1' }).stdout)
  assert.equal(held.state, 'held', held.error)
  assert.match(held.error, /goal/)
  const initial = ['ORDER spec', 'ORDER clarify', 'ORDER spec-check', 'ORDER tech', 'ORDER tech', 'ORDER tech']
  assert.deepEqual(calls(), initial)
  assert.deepEqual(held.issue, { provider: 'none' })
  assert.equal(json('retry', 'ORDER').state, 'queued')
  json('run')
  assert.deepEqual(JSON.parse(git('show', 'HEAD:ORDER.txt')), exampleSpec())
  const resumed = [...initial, 'ORDER spec-check', 'ORDER tech', 'ORDER build', 'ORDER review']
  assert.deepEqual(calls(), resumed)
  const doc = json('add', 'DOC', '下单指南', '文档更新', '--type', 'doc', '--entry', 'technical')
  assert.equal(doc.entry, 'technical')
  json('run')
  assert.deepEqual(JSON.parse(git('show', 'HEAD:DOC.txt')), exampleSpec('doc'))
  assert.deepEqual(calls(), [...resumed, 'DOC spec', 'DOC clarify', 'DOC spec-check', 'DOC tech', 'DOC build', 'DOC review'])
})

test('只有审查结论或默认 gh 无 origin 时均不得进入开发', t => {
  // No origin is configured. The default provider fails its local Git check before any API call.
  const { cli, json, git, calls } = project(t, { defaultIssues: true })
  assert.equal(git('remote'), '')
  json('add', 'NO-EVIDENCE', '缺审查证据', '正文')
  json('add', 'NO-ISSUE', '缺 Issue 回执', '正文')
  cli(['run'], 1)
  const rows = json('status')
  for (const [id, error] of [['NO-EVIDENCE', /审查证据/], ['NO-ISSUE', /Issue.*origin/]]) {
    const row = rows.find(r => r.id === id)
    assert.equal(row.state, 'held')
    assert.match(row.error, error)
    assert.equal(row.issue, undefined)
  }
  assert.deepEqual(calls(), ['NO-EVIDENCE spec', 'NO-EVIDENCE clarify', 'NO-EVIDENCE spec-check',
    'NO-ISSUE spec', 'NO-ISSUE clarify', 'NO-ISSUE spec-check'])
})

test('规格通过后先创建 Issue 再开发，重试复核同一回执且不重复创建', t => {
  const { cli, json, git, calls, dir, cwd } = project(t, { defaultIssues: true })
  writeFileSync(join(dir, 'gh'), '#!' + process.execPath + '\n' + String.raw`
    const fs = require('node:fs')
    const { join } = require('node:path')
    const [method, endpoint] = process.argv.slice(6)
    const path = endpoint.split('?')[0]
    fs.appendFileSync(join(__dirname, 'calls'), method + ' ' + path + '\n')
    const issue = join(__dirname, 'issue.json')
    const repo = 'repos/Example/demo'
    if (method === 'GET' && path === repo) console.log('{"full_name":"Example/demo"}')
    else if (method === 'GET' && path === repo + '/issues') console.log('[]')
    else if (method === 'POST' && path === repo + '/issues') {
      const data = JSON.parse(fs.readFileSync(0, 'utf8'))
      const row = { ...data, number: 17, html_url: 'https://github.com/Example/demo/issues/17' }
      fs.writeFileSync(issue, JSON.stringify(row), { flag: 'wx' })
      console.log(JSON.stringify(row))
    } else if (method === 'GET' && path === repo + '/issues/17') console.log(fs.readFileSync(issue, 'utf8'))
    else process.exit(1)
  `, { mode: 0o700 })
  git('remote', 'add', 'origin', 'https://github.com/Example/demo.git')
  mkdirSync(join(cwd, '.factory/state'), { recursive: true }) // Read legacy events.jsonl below.
  json('add', 'ORDER', '提交草稿', '私有工单正文')

  // Exercise the retry command after a real post-Issue build hold.
  const [held] = JSON.parse(cli(['run'], 1, { MOCK_NO_CHANGE: '1' }).stdout)
  assert.equal(held.state, 'held', held.error)
  assert.match(held.error, /NO_CHANGES/)
  const { gate, issue } = json('spec', 'show', 'ORDER')
  assert.deepEqual(issue, { provider: 'gh', number: 17, url: 'https://github.com/Example/demo/issues/17', digest: gate.digest })
  const posted = readFileSync(join(dir, 'issue.json'), 'utf8')
  assert.ok(posted.includes('factory-ticket:ORDER sha256:' + gate.digest))
  assert.doesNotMatch(posted, /私有工单正文/)

  assert.deepEqual(json('retry', 'ORDER').issue, issue)
  const [done] = json('run')
  assert.equal(done.state, 'merged')
  assert.deepEqual(done.issue, issue)
  for (const { attempt } of [held, done]) {
    const log = join(cwd, '.factory/state/runs/ORDER', String(attempt), 'events.jsonl')
    const events = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const stages = events.filter(e => ['spec-gate', 'issue', 'issue-ready', 'build'].includes(e.stage))
    assert.deepEqual(stages.map(e => e.stage), ['spec-gate', 'issue', 'issue-ready', 'build'])
    assert.equal(stages[0].ok, true)
    assert.equal(stages[0].digest, issue.digest)
    assert.equal(stages[2].number, issue.number)
  }
  assert.deepEqual(calls(), [
    'ORDER spec', 'ORDER clarify', 'ORDER spec-check', 'GET repos/Example/demo', 'GET repos/Example/demo/issues',
    'POST repos/Example/demo/issues', 'ORDER tech', 'ORDER build',
    'ORDER spec-check', 'GET repos/Example/demo', 'GET repos/Example/demo/issues/17', 'ORDER tech', 'ORDER build', 'ORDER review'
  ])
})
