import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classify, retro } from '../src/retro.mjs'

const SECRET = 'SECRET-token-sk-123 /home/user/.env'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-'))
  const run = (id, n, events, files = {}) => {
    const dir = path.join(root, '.factory', 'state', 'runs', id, String(n))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'events.jsonl'), events.map(e => typeof e === 'string' ? e : JSON.stringify(e)).join('\n') + '\n')
    for (const [name, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(v))
  }
  const ev = (stage, round, extra = {}) => ({ at: 'x', stage, ...(round == null ? {} : { round }), ...extra })
  // a：首轮检查失败，修复后检查通过、评审 PASS，集成合并。
  run('a', 1, [ev('start'), ev('spec', 0), ev('build', 0), ev('check', 0), ev('repair', 1), ev('check', 1), ev('review', 1), ev('approve', 1),
    ev('integrate', null, { latest: 'h' }), ev('integration-check', 1), ev('fast-forward'), ev('merged')],
  { '0-check.json': { ok: false, output: SECRET }, '1-check.json': { ok: true }, '1-review.json': { verdict: 'PASS', text: SECRET }, '1-integration-check.json': { ok: true } })
  // b：评审 FAIL 后修复轮检查失败，预算耗尽被拦截；第二次尝试集成检查失败。
  run('b', 1, [ev('start'), ev('spec', 0), ev('build', 0), ev('check', 0), ev('review', 0), ev('repair', 1), ev('check', 1),
    ev('held', null, { error: 'Repair budget exhausted: Check failed: ' + SECRET })],
  { '0-check.json': { ok: true }, '0-review.json': { verdict: 'FAIL', text: SECRET }, '1-check.json': { ok: false } })
  run('b', 2, [ev('start'), ev('spec', 0), ev('build', 0), ev('check', 0), ev('review', 0), ev('approve', 0), ev('integrate'),
    ev('integration-check', 0), ev('held', null, { error: 'Integration check failed' }), 'not json', ev('mystery')],
  { '0-check.json': { ok: true }, '0-review.json': { verdict: 'PASS' }, '0-integration-check.json': { ok: false } })
  const tickets = [
    { id: 'a', title: SECRET, state: 'merged', attempt: 1 },
    { id: 'b', title: SECRET, state: 'held', attempt: 2, error: 'Integration check failed ' + SECRET },
    { id: 'c', state: 'failed', attempt: 1, error: 'Coordinator interrupted. ' + SECRET },
    { id: 'a', state: 'failed', attempt: 9 },
    { id: '../x', state: 'failed', attempt: 1 }
  ]
  return { root, tickets, run }
}

test('classify uses fixed engine prefixes only', () => {
  assert.equal(classify('Protected path: .factory/x'), '受保护路径')
  assert.equal(classify('No changes'), '无改动')
  assert.equal(classify('NO_CHANGES: build 未产生可提交的变更'), '无改动')
  assert.equal(classify('NO_CHANGES: repair 未改变上一轮候选'), '无改动')
  assert.equal(classify('see NO_CHANGES: repair'), '其他失败')
  assert.equal(classify('Repair budget exhausted: Check failed: {}'), '修复预算耗尽')
  assert.equal(classify('build 超时 (10 ms)'), '角色执行失败')
  assert.equal(classify('see Protected path: x'), '其他失败')
  assert.equal(classify(''), null)
  assert.equal(classify(undefined), null)
})

test('metrics come from check ok, review verdict and event stages', t => {
  const { root, tickets } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const r = retro(root, tickets)
  assert.match(r, /\| 检查通过（check\.json ok） \| 60\.0%（3\/5） \|/)
  assert.match(r, /\| 历史评审 PASS（review\.json verdict） \| 66\.7%（2\/3） \|/)
  assert.match(r, /\| 修复轮检查通过（机器检查） \| 50\.0%（1\/2） \|/)
  assert.match(r, /\| 集成检查失败 \| 1 \|/)
  assert.match(r, /\| 运行 \| 3 次有日志；缺失 0，损坏行 1，未知阶段 1 \|/)
  assert.match(r, /\| spec \| spec-drafted .*\n.*\n\| 3 \| 0 \|/)
  // build check repair review approve policy needs-human merge-queued rejected integrate
  assert.match(r, /\| 3 \| 5 \| 2 \| 3 \| 2 \| 0 \| 0 \| 0 \| 0 \| 2 \|/)
  assert.match(r, /\| `a` \| 已合并 \| 1 \| 1 \| 0 \| 1 \| 1 \| 0 \| — \| — \|/)
  assert.match(r, /\| `b` \| 拦截 \| 2 \| 1 \| 1 \| 1 \| 0 \| 1 \| 集成检查失败 \| integrate \|/)
  assert.match(r, /\| `c` \| 失败 \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \| 协调器中断 \| — \|/)
  assert.match(r, /`a`（重复，已忽略）/)
  assert.match(r, /（无效标识） \| 失败 .*无效工单标识/)
  assert.match(r, /\| 合并率（已合并 \/ 有尝试） \| 25\.0%（1\/4） \|/)
  for (const c of ['修复预算耗尽', '集成检查失败', '协调器中断', '无效工单标识']) assert.match(r, new RegExp(`依据：“${c}”导致 1 次失败或拦截.*验证：`))
  assert.match(r, /依据：检查未通过 2 次/)
  assert.doesNotMatch(r, /依据：评审 FAIL|提高评审 PASS/)
  assert.match(r, /依据：修复 2 轮，仅 1 轮/)
})

test('report never echoes sensitive content', t => {
  const { root, tickets } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const r = retro(root, tickets)
  assert.ok(!r.includes(SECRET))
  assert.doesNotMatch(r, /\.env|not json|mystery/)
  assert.ok(!r.includes(root))
})

test('empty input gives no suggestions; arguments validated', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  assert.match(retro(root, []), /暂无工单。[\s\S]*不提出新建议/)
  assert.throws(() => retro('', []), TypeError)
  assert.throws(() => retro(root, {}), TypeError)
  assert.throws(() => retro(root, [], { write: 'yes' }), TypeError)
})

test('write is idempotent, private and refuses symlinked dirs', t => {
  const { root, tickets } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const first = retro(root, tickets, { write: true })
  assert.equal(retro(root, tickets, { write: true }), first)
  const rel = first.match(/已写入 `([^`]+)`/)[1]
  assert.match(rel, /^\.agents\/notes\/factory\/retro-[0-9a-f]{16}\.md$/)
  const file = path.join(root, rel)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)])
  fs.writeFileSync(file, 'tampered')
  assert.throws(() => retro(root, tickets, { write: true }), /拒绝覆盖/)

  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-out-'))
  t.after(() => fs.rmSync(other, { recursive: true, force: true }))
  fs.rmSync(path.join(root, '.agents'), { recursive: true })
  fs.symlinkSync(other, path.join(root, '.agents'))
  assert.throws(() => retro(root, tickets, { write: true }), /拒绝写入/)
  assert.deepEqual(fs.readdirSync(other), [])
})

test('复盘区分人工决策和机器检查，不依赖模型评审裁定', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-policy-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const tickets = ['needs-human','merge-queued','rejected'].map((state,i) => ({
    id:'M'+i, state, attempt:1, merge:{decision:{reason:SECRET}}
  }))
  const dir = path.join(root,'.factory/state/runs/M0/1')
  fs.mkdirSync(dir, {recursive:true})
  const log = ['repair','check','review','policy','needs-human'].map(stage => JSON.stringify({stage, round:1}))
  fs.writeFileSync(path.join(dir,'events.jsonl'), log.join('\n'))
  fs.writeFileSync(path.join(dir,'1-check.json'), JSON.stringify({ok:true}))
  const report = retro(root, tickets)
  assert.match(report, /修复轮检查通过（机器检查） \| 100\.0%（1\/1）/)
  for (const name of ['待人工确认','等待合并','已拒绝']) assert.ok(report.includes('| '+name+' | 1 |'))
  assert.match(report, /未知阶段 0/)
  assert.ok(!report.includes(SECRET))
})

test('PR stages are counted separately and only synced PRs are merged', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-pr-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const stages = ['pr-ready', 'pr-open', 'merged']
  const tickets = stages.map((state, i) => {
    const id = 'P' + i
    const dir = path.join(root, '.factory/state/runs', id, '1')
    fs.mkdirSync(dir, { recursive:true })
    const log = ['integrate', 'integration-check', ...stages.slice(0, i + 1)]
    fs.writeFileSync(path.join(dir, 'events.jsonl'), log.map(stage => JSON.stringify({stage})).join('\n'))
    return {id, state, attempt:1, pr:{url:SECRET}}
  })
  const report = retro(root, tickets)
  assert.ok(!report.includes(SECRET))
  for (const name of ['待创建 PR', '已创建 PR', '已合并']) assert.ok(report.includes('| ' + name + ' | 1 |'))
  assert.match(report, /未知阶段 0/)
  assert.ok(report.includes('33.3%（1/3）'))
  assert.ok(report.includes('| integrate | pr-ready | pr-open |'))
  assert.ok(report.includes('| 3 | 3 | 2 |'))
})

test('planning and issue stages survive clarification across attempts without counting code repairs', t => {
  const { root, run } = fixture()
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const log = stages => stages.map(stage => ({stage, questionId:SECRET, errors:[SECRET]}))
  const draft = ['start','spec','spec-drafted','clarify','needs-clarification']
  run('waiting', 1, log(draft))
  run('done', 1, log([...draft,'queued']))
  run('done', 2, log(['start','clarify','clarified','spec-check','spec-gate','spec-fix','spec-revised',
    'spec-check','spec-gate','issue','issue-ready','build','check','review','policy','merge-queued',
    'integrate','integration-check','fast-forward','merged']))
  const report = retro(root, [
    {id:'waiting', state:'needs-clarification', attempt:1, planning:{pending:{question:SECRET}}},
    {id:'done', state:'merged', attempt:2, planning:{answers:[{answer:SECRET}], spec:SECRET}, issue:{url:SECRET}}
  ])
  assert.ok(!report.includes(SECRET))
  assert.match(report, /未知阶段 0/)
  assert.ok(report.includes('| 待澄清 | 1 |'))
  assert.ok(report.includes('| spec | spec-drafted | clarify | clarification-required | needs-clarification | queued | clarified | tech | tech-planned | spec-check | spec-gate | spec-fix | spec-revised | issue | issue-ready |'))
  assert.ok(report.includes('| 2 | 2 | 3 | 0 | 2 | 1 | 1 | 0 | 0 | 2 | 2 | 1 | 1 | 1 | 1 |'))
  assert.ok(report.includes('| `done` | 已合并 | 2 | 0 | 0 | 0 | 0 | 0 |'))
  assert.ok(report.includes('不提出新建议'))
})
