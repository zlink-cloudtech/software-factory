import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, linkSync, readdirSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WORKFLOW, botMap } from '../src/contract.mjs'

const bin = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
const factory = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' })
const temp = mkdtempSync(join(tmpdir(), 'factory-cli-'))
test.after(() => rmSync(temp, { recursive: true, force: true }))
const tmp = () => mkdtempSync(join(temp, 'project-'))

test('help 打印中文用法', () => {
  for (const args of [[], ['help'], ['--help'], ['run', '-h']]) {
    const r = factory(tmp(), ...args)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /用法/)
    assert.match(r.stdout, /factory init/)
    assert.match(r.stdout, /factory workflow/)
    assert.match(r.stdout, /--entry product\|technical/)
    assert.match(r.stdout, /factory build \[orca\|codex\|dsh\]/)
    assert.doesNotMatch(r.stdout, /gateway|网关|四个/i)
  }
})

const packageJson = () => JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))

test('--version 与 -V 输出实际执行包的包名和版本，-v 与 version 仍是未知命令', () => {
  const { name, version } = packageJson()
  const expected = `${name} ${version}\n`
  const long = factory(tmp(), '--version')
  assert.equal(long.status, 0, long.stderr)
  assert.equal(long.stdout, expected)
  assert.equal(long.stderr, '')
  const short = factory(tmp(), '-V')
  assert.equal(short.status, 0, short.stderr)
  assert.equal(short.stdout, long.stdout)
  assert.equal(short.stderr, long.stderr)
  for (const args of [['-v'], ['version']]) {
    const r = factory(tmp(), ...args)
    assert.equal(r.status, 2, args.join(' '))
    assert.match(r.stderr, /未知命令/)
    assert.equal(r.stdout, '')
  }
})

test('--version 在空目录中可用，不依赖当前目录的项目 package.json', () => {
  const { name, version } = packageJson()
  const expected = `${name} ${version}\n`
  const empty = tmp()
  for (const flag of ['--version', '-V']) {
    const r = factory(empty, flag)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, expected)
    assert.deepEqual(readdirSync(empty), [])
  }
  const fake = tmp()
  writeFileSync(join(fake, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '9.9.9' }))
  const r = factory(fake, '--version')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, expected)
  assert.doesNotMatch(r.stdout, /fake-pkg|9\.9\.9/)
})

test('--version 忽略 --state-dir 参数且不创建目录', () => {
  const { name, version } = packageJson()
  const expected = `${name} ${version}\n`
  const missing = join(tmp(), 'missing')
  const cwd = tmp()
  const cases = [
    ['--version', '--state-dir', missing],
    ['--state-dir', missing, '--version'],
    ['-V', '--state-dir', 'relative/dir'],
    ['--version', '--state-dir'],
  ]
  for (const args of cases) {
    const r = factory(cwd, ...args)
    assert.equal(r.status, 0, args.join(' '))
    assert.equal(r.stdout, expected)
    assert.equal(r.stderr, '')
  }
  assert.equal(existsSync(missing), false)
  assert.equal(existsSync(join(cwd, 'relative')), false)
  assert.deepEqual(readdirSync(cwd), [])
})

test('--version 不读写 FACTORY_HOME，也不向遥测端点发送请求', async t => {
  const { name, version } = packageJson()
  const expected = `${name} ${version}\n`
  const requests = []
  const server = createServer((req, res) => { requests.push(req.url); res.writeHead(200); res.end() })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const home = tmp()
  const env = { FACTORY_HOME: home, OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${server.address().port}` }
  for (const flag of ['--version', '-V']) {
    const r = run(bin, tmp(), [flag], env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, expected)
    assert.equal(r.stderr, '')
  }
  await delay(50)
  assert.deepEqual(requests, [])
  assert.deepEqual(readdirSync(home), [])
})

test('help 列出 --version 与 -V，不列出 -v 或 version 入口', () => {
  const r = factory(tmp(), 'help')
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /--version \| -V\s+显示当前 CLI 的包名和版本号/)
  assert.doesNotMatch(r.stdout, /^\s*factory -v\b/m)
  assert.doesNotMatch(r.stdout, /factory version\b/)
})

test('package.json 缺失或缺少 name/version 时版本命令失败并给出中文错误', () => {
  for (const mutate of [
    source => rmSync(join(source, 'package.json')),
    source => writeFileSync(join(source, 'package.json'), JSON.stringify({ name: packageJson().name })),
    source => writeFileSync(join(source, 'package.json'), JSON.stringify({ version: packageJson().version })),
    source => writeFileSync(join(source, 'package.json'), '{'),
  ]) {
    const source = copySource()
    mutate(source)
    for (const flag of ['--version', '-V']) {
      const r = run(join(source, 'bin/factory.mjs'), tmp(), [flag])
      assert.notEqual(r.status, 0, r.stdout)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /错误：.*package\.json/)
    }
  }
})

test('非法参数返回退出码 2 与中文错误', () => {
  const dir = tmp()
  const cases = [
    [['nope'], /未知命令/],
    [['init', '--bogus'], /未知选项/],
    [['init', '--runner', 'vim'], /运行器不合法/],
    [['install'], /缺少必需参数/],
    [['install', 'vscode'], /安装目标不合法/],
    [['install', 'codex', '--bots'], /仅适用于 orca/],
    [['install', 'dsh', '--takeover'], /仅适用于 orca/],
    [['build', 'vscode'], /构建目标不合法/],
    [['build', 'orca', 'codex'], /多余的参数/],
    [['build', '--out', ''], /输出目录不能为空/],
    [['workflow', 'extra'], /多余的参数/],
    [['workflow', '--team', '../etc'], /团队名不合法/],
    [['build', '--team', '../etc'], /团队名不合法/],
    [['add', 'a1', 'only-title'], /缺少必需参数/],
    [['add', '../x', 't', 'b'], /工单 id 不合法/],
    [['add', 'GW..42', 't', 'b'], /工单 id 不合法/],
    [['add', 'GW.', 't', 'b'], /工单 id 不合法/],
    [['add', 'GW.2', 't', 'b', '--after', 'GW.LOCK'], /依赖工单 id 不合法/],
    [['retry', 'a'.repeat(81)], /工单 id 不合法/],
    [['init', '--team', '../alt'], /团队名不合法/],
    [['add', 'a1', 't', 'b', '--after', 'a1'], /不能依赖自身/],
    [['status', 'extra'], /多余的参数/],
    [['run', '--watch=yes'], /错误/],
  ]
  for (const [args, re] of cases) {
    const r = factory(dir, ...args)
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`)
    assert.match(r.stderr, re, args.join(' '))
  }
  assert.equal(existsSync(join(dir, '.factory')), false)
})

test('缺少配置时 run/context 给出友好提示', () => {
  const r = factory(tmp(), 'context', 'x')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /factory init/)
})

test('init 生成默认配置与 gitignore 条目', () => {
  const dir = tmp()
  writeFileSync(join(dir, '.gitignore'), 'node_modules/')
  const r = factory(dir, 'init', '--runner', 'dsh')
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /提交/)
  const config = JSON.parse(readFileSync(join(dir, '.factory', 'config.json'), 'utf8'))
  assert.deepEqual({ ...config, baseBranch: undefined }, {
    team: 'standard', runner: 'dsh', baseBranch: undefined, concurrency: 2, maxRepairs: 1,
    issues: { provider: 'gh' },
    check: ['npm', 'test'], protectedPaths: ['.github/', '.env*'], knowledge: [], docs: { languages: ['en'], primary: 'en' },
    merge: { mode: 'risk-based', maxDiffLines: 400, humanPaths: ['.github/', 'package.json', 'package-lock.json', 'migrations/'] },
  })
  assert.equal(typeof config.baseBranch, 'string')
  assert.ok(config.baseBranch.length > 0)
  const gi = readFileSync(join(dir, '.gitignore'), 'utf8').split('\n')
  assert.ok(gi.includes('node_modules/'))
  assert.ok(gi.includes('.factory/state/'))
  assert.ok(gi.includes('.factory/local.json'))
  rmSync(dir, { recursive: true, force: true })
})

test('init 不覆盖已有配置，gitignore 不重复追加', () => {
  const dir = tmp()
  assert.equal(factory(dir, 'init').status, 0)
  const file = join(dir, '.factory', 'config.json')
  writeFileSync(file, '{"team":"custom"}\n')
  const r = factory(dir, 'init', '--runner', 'dsh')
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /未覆盖/)
  assert.equal(readFileSync(file, 'utf8'), '{"team":"custom"}\n')
  const gi = readFileSync(join(dir, '.gitignore'), 'utf8')
  assert.equal(gi.match(/\.factory\/state\//g).length, 1)
  assert.equal(gi.match(/\.factory\/local\.json/g).length, 1)
  rmSync(dir, { recursive: true, force: true })
})

test('init validates the entire destination before writing, including broken links and hard links', () => {
  const external = tmp()
  const outside = join(external, 'file')
  writeFileSync(outside, 'unchanged')
  for (const name of ['.factory', '.factory/config.json', '.factory/local.json', '.gitignore']) {
    const cwd = tmp()
    const path = join(cwd, name)
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(name === '.factory' ? external : name.endsWith('json') ? join(external, 'missing') : outside, path)
    const result = factory(cwd, 'init')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /拒绝链接/)
    assert.ok(!existsSync(join(cwd, '.factory/config.json')))
    if (name !== '.gitignore') assert.ok(!existsSync(join(cwd, '.gitignore')))
  }
  const cwd = tmp()
  linkSync(outside, join(cwd, '.gitignore'))
  assert.equal(factory(cwd, 'init').status, 1)
  assert.ok(!existsSync(join(cwd, '.factory')))
  assert.equal(readFileSync(outside, 'utf8'), 'unchanged')
  const malformed = tmp()
  mkdirSync(join(malformed, '.gitignore'))
  assert.equal(factory(malformed, 'init').status, 1)
  assert.ok(!existsSync(join(malformed, '.factory')))
})

test('one shared CLI installs and rebuilds alternate teams across native targets', () => {
  const source = tmp()
  const cwd = tmp()
  const project = dirname(dirname(bin))
  for (const name of ['bin', 'teams', 'src', 'skills', 'package.json']) {
    cpSync(join(project, name), join(source, name), { recursive: true })
  }
  const team = JSON.parse(readFileSync(join(source, 'teams/standard.json')))
  team.name = 'alt'
  team.roles.spec = { prompt: 'Alternate spec', description: 'Alternative' }
  writeFileSync(join(source, 'teams/alt.json'), JSON.stringify(team))

  const invoke = (folder, ...args) => execFileSync(process.execPath, [join(folder, 'bin/factory.mjs'), ...args], { cwd })
  invoke(source, 'install', 'codex', '--team', 'alt')
  assert.ok(!existsSync(join(source, 'dist')))
  assert.ok(!existsSync(join(cwd, 'dist')))
  const runtime = join(cwd, '.factory/tools/codex')
  assert.ok(!existsSync(join(runtime, 'bin')))
  assert.ok(!existsSync(join(runtime, 'src')))
  invoke(source, 'init', '--team', 'alt')
  assert.equal(JSON.parse(readFileSync(join(cwd, '.factory/config.json'))).team, 'alt')
  invoke(source, 'build', '--team', 'alt')
  assert.equal(JSON.parse(readFileSync(join(cwd, 'dist/codex/manifest.json'))).team, 'alt')
  assert.ok(!existsSync(join(runtime, 'dist')))
  invoke(source, 'install', 'dsh', '--team', 'alt', '--project-only')
  assert.ok(existsSync(join(cwd, '.factory/tools/dsh/teams/alt.json')))
  const other = tmp()
  execFileSync(process.execPath, [join(source, 'bin/factory.mjs'), 'init', '--team', 'alt'], { cwd: other })
  assert.equal(JSON.parse(readFileSync(join(other, '.factory/config.json'))).team, 'alt')
})

test('dotted dependencies appear on the board, SIGTERM closes the server', { timeout: 10000 }, async t => {
  const cwd = tmp()
  assert.equal(factory(cwd, 'init').status, 0)
  assert.equal(factory(cwd, 'add', 'GW.1', 'title', 'body').status, 0)
  assert.equal(factory(cwd, 'add', 'GW.2', 'title', 'body', '--after', 'GW.1').status, 0)
  const child = spawn(process.execPath, [bin, 'web', '--current', '--port', '0'], { cwd })
  t.after(() => child.kill('SIGKILL'))
  const [output] = await once(child.stdout, 'data')
  const url = output.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)[0]
  const { tickets } = await (await fetch(url + 'api/board')).json()
  assert.deepEqual(tickets.find(t => t.id === 'GW.2').dependsOn, ['GW.1'])
  const exit = once(child, 'exit')
  child.kill('SIGTERM')
  assert.equal((await exit)[0], 0)
})

test('SIGTERM stops the detached runner before exiting watch mode', { timeout: 15000 }, async t => {
  const cwd = tmp()
  mkdirSync(join(cwd, '.factory/state'), { recursive: true }) // Check legacy on-disk state.
  const pidFile = join(tmp(), 'runner.pid')
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '-b', 'work')
  assert.equal(factory(cwd, 'init').status, 0)
  const command = [process.execPath, '-e',
    'const fs = require("node:fs"); const pending = process.argv[1] + ".tmp"; fs.writeFileSync(pending, String(process.pid)); fs.renameSync(pending, process.argv[1]); setInterval(() => {}, 500)', pidFile]
  writeFileSync(join(cwd, '.factory/local.json'), JSON.stringify({ issues: { provider: 'none' }, runner: 'command', command, agentTimeoutMs: 12000 }))
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.com', 'commit', '--no-gpg-sign', '-m', 'init')
  assert.equal(factory(cwd, 'add', 'GW', 'title', 'body').status, 0)
  const child = spawn(process.execPath, [bin, 'run', '--watch'], { cwd })
  t.after(() => child.kill('SIGKILL'))
  let diagnostics = ''
  child.stderr.on('data', chunk => { diagnostics += chunk })
  for (let i = 0; i < 200 && !existsSync(pidFile) && child.exitCode === null; i++) await delay(30)
  assert.ok(existsSync(pidFile), 'runner did not start: ' + diagnostics)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  assert.ok(pid > 1)
  const exit = once(child, 'exit')
  child.kill('SIGTERM')
  assert.equal((await exit)[0], 143)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.ok(!lstatSync(join(cwd, '.factory/state/coordinator.lock'), { throwIfNoEntry: false }))
})

test('必需库缺口阻止领取与模型调用，context 保留诊断，每个岗位重新核对入口', t => {
  const cwd = tmp(), lib = tmp(), marker = join(tmp(), 'calls')
  mkdirSync(join(cwd, '.factory/state'), { recursive: true }) // Check legacy on-disk state.
  const alias = mkdtempSync('/tmp/factory-kb-')
  t.after(() => rmSync(alias, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '-b', 'work')
  assert.equal(factory(cwd, 'init').status, 0)
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.com', 'commit', '--no-gpg-sign', '-m', 'init')
  const entry = join(lib, 'index.md')
  writeFileSync(entry, '# 入口')
  writeFileSync(join(lib, 'empty.md'), ' \n')
  writeFileSync(join(lib, 'note.txt'), 'not Markdown')
  writeFileSync(join(alias, 'index.md'), '# 临时库')
  symlinkSync(lib, join(lib, 'linked'))
  symlinkSync(entry, join(lib, 'link.md'))
  const source = { root: lib, entry: 'index.md', kind: 'product', required: true }
  const configure = knowledge => writeFileSync(join(cwd, '.factory/local.json'), JSON.stringify({
    issues: { provider: 'none' }, runner: 'command', knowledge, command: [process.execPath, '--input-type=module', '-e', `
      import fs from 'node:fs'
      import { commandSpecReply } from ${JSON.stringify(new URL('./worker-fixture.mjs', import.meta.url))}
      fs.appendFileSync(process.argv[1], process.env.FACTORY_ROLE)
      fs.unlinkSync(process.argv[2])
      console.log(commandSpecReply(fs.readFileSync(0, 'utf8')).text)
    `, marker, entry]
  }))
  assert.equal(factory(cwd, 'add', 'GW1', 'title', 'body').status, 0)
  for (const patch of [
    { entry: 'missing.md' }, { entry: 'empty.md' }, { entry: 'link.md' }, { entry: 'linked/index.md' },
    { root: join(lib, 'linked') }, { entry: '../index.md' }, { entry: 'a\\..\\index.md' }, { entry },
    { entry: 'note.txt' }, { kind: 'other' }, { required: 'true' }, Array(13).fill(source)
  ]) {
    configure(Array.isArray(patch) ? patch : [{ ...source, ...patch }])
    const result = factory(cwd, 'run')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /必需的 knowledge 入口不可用/)
    assert.match(factory(cwd, 'context').stdout, /资料缺口/)
    assert.ok(!existsSync(marker))
  }
  configure([source, { ...source, root: relative(cwd, lib) }, { ...source, root: alias },
    { ...source, required: false, entry: 'missing.md' }])
  assert.match(factory(cwd, 'context').stdout, /临时库/)
  const result = factory(cwd, 'run')
  assert.equal(result.status, 1)
  const error = JSON.parse(readFileSync(join(cwd, '.factory/state/runs/GW1/1/error.json')))
  assert.equal(error.stage, 'clarify')
  assert.match(error.message, /必需的 knowledge 入口不可用/)
  assert.equal(readFileSync(marker, 'utf8'), 'spec')
})

const copySource = () => {
  const source = tmp()
  for (const name of ['bin', 'teams', 'src', 'skills', 'package.json']) {
    cpSync(join(dirname(dirname(bin)), name), join(source, name), { recursive: true })
  }
  return source
}
const run = (cli, cwd, args, env = {}) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })

test('build 默认全平台输出到调用目录 dist，可按平台筛选并指定 --out', () => {
  const source = copySource(), cli = join(source, 'bin/factory.mjs')
  const cwd = tmp()
  const all = run(cli, cwd, ['build'])
  assert.equal(all.status, 0, all.stderr)
  assert.deepEqual(Object.keys(JSON.parse(all.stdout)).sort(), ['codex', 'dsh', 'orca'])
  for (const target of ['orca', 'codex', 'dsh']) {
    assert.equal(JSON.parse(readFileSync(join(cwd, 'dist', target, 'manifest.json'))).team, 'standard')
  }
  assert.ok(!existsSync(join(source, 'dist')))

  const other = tmp()
  const one = run(cli, other, ['build', 'codex', '--out', 'pkg'])
  assert.equal(one.status, 0, one.stderr)
  assert.deepEqual(Object.keys(JSON.parse(one.stdout)), ['codex'])
  assert.ok(existsSync(join(other, 'pkg/codex/manifest.json')))
  assert.ok(!existsSync(join(other, 'pkg/orca')))
  assert.ok(!existsSync(join(other, 'dist')))
  assert.ok(!existsSync(join(source, 'dist')))
})

test('install 仅在临时目录构建目标平台并回收，不改源码或当前目录 dist', () => {
  const source = copySource(), cli = join(source, 'bin/factory.mjs')
  const scratch = tmp()
  for (const args of [['install', 'codex', '--dry-run'], ['install', 'dsh', '--project-only']]) {
    const cwd = tmp()
    const r = run(cli, cwd, args, { TMPDIR: scratch })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(r.stdout).target, args[1])
    assert.ok(!existsSync(join(source, 'dist')))
    assert.ok(!existsSync(join(cwd, 'dist')))
    assert.deepEqual(readdirSync(scratch), [])
  }
  // A build failure still cleans up the temporary directory.
  const r = run(cli, tmp(), ['install', 'codex', '--team', 'missing'], { TMPDIR: scratch })
  assert.equal(r.status, 1)
  assert.deepEqual(readdirSync(scratch), [])
})

test('install --bots 读取项目 orcaBots 映射，其余情况不读取用户配置', () => {
  const home = tmp()
  const bots = join(home, '.orca', 'bots')
  const addBot = name => {
    mkdirSync(join(bots, name), { recursive: true })
    writeFileSync(join(bots, name, 'bot.json'), JSON.stringify({ name }))
  }
  const env = { HOME: home, USERPROFILE: home }
  const roles = Object.keys(botMap({}))
  const solo = Object.fromEntries(roles.map(role => [role, 'Solo']))
  addBot('Solo')

  // config.json alone, without local.json, supplies the mapping.
  const cwd = tmp()
  mkdirSync(join(cwd, '.factory'))
  writeFileSync(join(cwd, '.factory/config.json'), JSON.stringify({ orcaBots: solo }))
  let r = run(bin, cwd, ['install', 'orca', '--bots', '--dry-run'], env)
  assert.equal(r.status, 0, r.stderr)
  assert.ok(JSON.parse(r.stdout).changed.includes('bot/Solo/SKILL.md'))

  // local.json alone, without config.json, also works and shallow-merges over config.
  const local = tmp()
  mkdirSync(join(local, '.factory'))
  writeFileSync(join(local, '.factory/local.json'), JSON.stringify({ orcaBots: solo }))
  r = run(bin, local, ['install', 'orca', '--takeover', '--dry-run'], env)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).takeover, true)
  writeFileSync(join(cwd, '.factory/local.json'), JSON.stringify({ orcaBots: { ...solo, spec: 'Nobody' } }))
  r = run(bin, cwd, ['install', 'orca', '--bots', '--dry-run'], env)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /缺少 Orca 机器人 Nobody/)

  // Neither file: team defaults apply.
  r = run(bin, tmp(), ['install', 'orca', '--bots', '--dry-run'], env)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /缺少 Orca 机器人 Factory/)

  // Invalid mappings and malformed or linked files are rejected.
  for (const [content, re] of [
    [{ orcaBots: { ghost: 'Solo' } }, /未知 Orca 岗位/],
    [{ orcaBots: ['Solo'] }, /机器人映射必须/],
    [{ orcaBots: { spec: ' ' } }, /无效的 Orca 机器人名称/],
    ['{', /本地配置 解析失败/],
    [[], /本地配置必须是 JSON 对象/],
  ]) {
    writeFileSync(join(cwd, '.factory/local.json'), typeof content === 'string' ? content : JSON.stringify(content))
    r = run(bin, cwd, ['install', 'orca', '--bots', '--dry-run'], env)
    assert.equal(r.status, 1)
    assert.match(r.stderr, re)
  }
  rmSync(join(cwd, '.factory/local.json'))
  symlinkSync(join(cwd, '.factory/config.json'), join(cwd, '.factory/local.json'))
  r = run(bin, cwd, ['install', 'orca', '--bots', '--dry-run'], env)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /拒绝链接/)

  // Without --bots/--takeover the project config is never read.
  rmSync(join(cwd, '.factory/local.json'))
  writeFileSync(join(cwd, '.factory/local.json'), '{')
  for (const target of ['orca', 'codex']) {
    r = run(bin, cwd, ['install', target, '--dry-run'], env)
    assert.equal(r.status, 0, r.stderr)
  }
  assert.ok(!existsSync(join(bots, 'Solo', 'skills')))
  assert.ok(!existsSync(join(cwd, '.factory/tools')))
})

test('workflow 打印团队流程与机器人映射，无需项目配置', () => {
  const cwd = tmp()
  const r = factory(cwd, 'workflow')
  assert.equal(r.status, 0, r.stderr)
  const team = JSON.parse(readFileSync(join(dirname(dirname(bin)), 'teams/standard.json')))
  assert.deepEqual(JSON.parse(r.stdout), { team: 'standard', stages: WORKFLOW, bots: botMap(team) })
  assert.equal(existsSync(join(cwd, '.factory')), false)
  const missing = factory(cwd, 'workflow', '--team', 'nope')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /团队 nope 不存在/)
})

test('native DSH preview checks the profile without writing or calling a plugin manager', () => {
  const cwd = tmp()
  const empty = tmp()
  const preview = (...args) => run(bin, cwd, ['install', 'dsh', '--dry-run', ...args],
    { HOME: empty, PATH: empty, DSH_HOME: empty })
  for (const profile of ['web', 'headless']) {
    const result = preview(...(profile === 'web' ? [] : ['--profile', profile]))
    assert.equal(result.status, 0, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.plugin.profile, profile)
    assert.equal(report.plugin.dryRun, true)
    assert.ok(report.changed.includes('.factory/tools/dsh/cordis.patch.yml'))
  }
  assert.notEqual(preview('--profile', '../other').status, 0)
  assert.notEqual(preview('--profile', 'web', '--project-only').status, 0)
  assert.deepEqual(readdirSync(empty), [])
  assert.deepEqual(readdirSync(cwd), [])
})

test('人工确认需要完整提交、理由和本机交互终端，拒绝工作进程和重复参数', () => {
  const cwd = tmp()
  const head = 'b'.repeat(40)
  const ticket = JSON.parse(factory(cwd, 'add', 'AUD-7', '审批', '核对候选', '--require-human').stdout)
  assert.equal(ticket.needsHuman, true)
  const path = join(cwd, '.factory/state/queue/AUD-7.json')
  const original = JSON.stringify({ ...ticket, head, attempt: 1, state: 'needs-human', merge: { reasons: ['explicit-human'] } })
  writeFileSync(path, original)
  for (const action of ['approve', 'reject']) {
    const cmd = [bin, action, ticket.id, '--head', head, '--reason', 'reviewed']
    const input = action + ' AUD-7 ' + head.slice(0, 12) + '\n'
    const tty = spawnSync(process.execPath, cmd, { cwd, input, encoding: 'utf8', env: {} })
    assert.equal(tty.status, 1)
    assert.match(tty.stderr, /交互终端/)
    const worker = spawnSync(process.execPath, cmd, { cwd, input, encoding: 'utf8', env: { FACTORY_WORKER: '1' } })
    assert.equal(worker.status, 1)
    assert.match(worker.stderr, /工作进程/)
    for (const args of [
      ['--head', head.slice(0, 12), '--reason', 'too short'],
      ['--head', head, '--reason', '  '],
      ['--head', head, '--head', head, '--reason', 'duplicate'],
      ['--head', head, '--reason', 'x', '--reason', 'y'],
      ['--head', head, '--reason', 'bad\ninput'],
      ['--head', head, '--reason', 'no', '--yes']
    ]) assert.equal(factory(cwd, action, ticket.id, ...args).status, 2)
  }
  assert.equal(readFileSync(path, 'utf8'), original)
})
