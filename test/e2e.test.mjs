// 端到端验证真实 CLI（bin/factory.mjs）：临时 Git 仓库 + 临时身份 + 仓库外独立 mock 脚本。
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const bin = join(repoRoot, 'bin', 'factory.mjs')
// 剔除宿主环境里残缺的 GIT_CONFIG_* 变量，保证 git 子进程行为确定。
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(k))),
  GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no',
}
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
const factory = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8', timeout: 120000 })
const ok = (r, what) => { assert.equal(r.status, 0, `${what} 失败（status=${r.status}）：\n${r.stderr || r.stdout}`); return r }
const json = r => JSON.parse(ok(r, '').stdout)

// 机器检查决定返修。评审故意输出旧协议的否决字样，验证它只能作为证据。
const MOCK = `
import fs from 'node:fs'
import { commandSpecReply } from ${JSON.stringify(new URL('./worker-fixture.mjs', import.meta.url))}
const reply = commandSpecReply(fs.readFileSync(0, 'utf8'))
const role = process.env.FACTORY_ROLE
const read = () => { try { return fs.readFileSync('feature.txt', 'utf8').trim() } catch { return '' } }
const write = text => fs.writeFileSync('feature.txt', text + '\\n')
const out = text => process.stdout.write(text + '\\n')
const fail = msg => { process.stderr.write(role + ': ' + msg + '\\n'); process.exit(1) }
if (reply) out(reply.text)
else if (role === 'build') {
  if (fs.existsSync('feature.txt')) fail('feature.txt 已存在')
  write('draft')
  out('构建：写入 draft。')
} else if (role === 'review') {
  if (read() !== 'fixed') fail('机器检查未拦截 draft')
  out('评审：文件已是 fixed。\\nFAIL')
} else if (role === 'repair') {
  if (read() !== 'draft') fail('修复基于 draft，实际 ' + JSON.stringify(read()))
  write('fixed')
  out('修复：改为 fixed。')
} else fail('未知岗位 ' + role)
`

test('真实 CLI 端到端：临时 Git 仓库完成 init/add/run/status/retro --write', t => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'factory-e2e-')))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const project = join(tmp, 'project'), mockDir = join(tmp, 'mock'), mock = join(mockDir, 'mock.mjs')
  mkdirSync(project); mkdirSync(mockDir)
  writeFileSync(mock, MOCK)

  // 临时仓库与临时提交身份
  git(project, 'init', '-b', 'main')
  git(project, 'config', 'user.name', 'E2E Factory')
  git(project, 'config', 'user.email', 'e2e@example.invalid')
  git(project, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(project, 'README.md'), '# e2e\n')
  git(project, 'add', 'README.md')
  git(project, 'commit', '-m', 'chore: seed')

  // init 生成配置与 .gitignore；local.json 指定 command runner、mock 脚本与检查命令
  ok(factory(project, 'init'), 'factory init')
  assert.equal(json({ status: 0, stdout: readFileSync(join(project, '.factory', 'config.json'), 'utf8') }).team, 'standard')
  const gi = readFileSync(join(project, '.gitignore'), 'utf8')
  assert.ok(gi.includes('.factory/state/') && gi.includes('.factory/local.json'))
  writeFileSync(join(project, '.factory', 'local.json'), JSON.stringify({
    issues: { provider: 'none' }, runner: 'command', command: [process.execPath, mock], concurrency: 1, maxRepairs: 1,
    check: [process.execPath, '-e', "require('node:assert/strict').equal(require('node:fs').readFileSync('feature.txt','utf8').trim(), 'fixed')"],
  }))
  ok(factory(project, 'init'), 'factory init 重复')
  git(project, 'add', '.factory/config.json', '.gitignore')
  git(project, 'commit', '-m', 'chore: configure factory')
  const base = git(project, 'rev-parse', 'HEAD')

  // 沿用文件存储，逐个检查旧项目的阶段证据。
  mkdirSync(join(project, '.factory/state'), { recursive: true })

  // add + run（不 watch）+ status
  assert.equal(json(factory(project, 'add', 'GW.1', '标题', '正文')).state, 'queued')
  const tickets = json(factory(project, 'run'))
  const gw = tickets.find(x => x.id === 'GW.1')
  assert.equal(gw?.state, 'merged', JSON.stringify(gw))
  const st = json(factory(project, 'status'))
  assert.equal(st.find(x => x.id === 'GW.1')?.state, 'merged')

  // git 与文件断言：已修复内容合入 main，历史含 build 与 repair 提交，工作区干净
  assert.equal(git(project, 'branch', '--show-current'), 'main')
  assert.equal(git(project, 'show', 'HEAD:feature.txt'), 'fixed')
  assert.equal(readFileSync(join(project, 'feature.txt'), 'utf8').trim(), 'fixed')
  const log = git(project, 'log', '--format=%s', `${base}..HEAD`).split('\n')
  assert.ok(log.some(s => s.includes('build')), log.join(' | '))
  assert.ok(log.some(s => s.includes('repair 1')), log.join(' | '))
  git(project, 'merge-base', '--is-ancestor', base, 'HEAD')
  assert.equal(git(project, 'status', '--porcelain', '--untracked-files=all'), '')

  // 规格审查独立留证，首轮机器检查失败时不应产生代码评审。
  const runDir = join(project, '.factory', 'state', 'runs', 'GW.1', String(gw.attempt))
  const record = name => JSON.parse(readFileSync(join(runDir, name), 'utf8'))
  const { spec } = JSON.parse(record('0-clarify.json').text)
  assert.ok(!Object.hasOwn(spec, 'tasks'))
  const plan = JSON.parse(record('0-tech.json').text)
  assert.deepEqual(Object.keys(plan).sort(), ['summary','tasks','version'])
  const allAcceptance = [...spec.scenarios.flatMap(row => row.acceptance), ...spec.journey]
  const planned = plan.tasks.flatMap(task => task.acceptance ?? [])
  assert.deepEqual([...new Set(planned)].sort(), allAcceptance.map(row => row.id).sort())
  const { coverage } = JSON.parse(record('0-spec-check.json').text)
  assert.deepEqual(coverage, allAcceptance.map(({ id, expected }) => ({ id, evidence: expected })))
  assert.equal(record('0-check.json').ok, false)
  assert.ok(!existsSync(join(runDir,'0-review.json')))
  assert.equal(record('1-check.json').ok, true)
  assert.match(record('1-review.json').text, /FAIL$/)
  assert.ok(!Object.hasOwn(record('1-review.json'), 'verdict'))
  assert.ok(!existsSync(join(runDir,'1-approve.json')))
  assert.equal(record('1-integration-check.json').ok, true)

  // retro --write 写出复盘报告并包含工单
  ok(factory(project, 'retro', '--write'), 'factory retro --write')
  const reports = readdirSync(join(project, '.agents', 'notes', 'factory')).filter(n => n.endsWith('.md'))
  assert.equal(reports.length, 1)
  const report = readFileSync(join(project, '.agents', 'notes', 'factory', reports[0]), 'utf8')
  assert.ok(report.includes('GW.1'))
  assert.ok(!existsSync(join(project, 'mock.mjs')))
})
