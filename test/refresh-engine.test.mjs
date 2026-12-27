import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from '../src/build.mjs'
import { botMap } from '../src/contract.mjs'
import { install } from '../src/install.mjs'
import { update } from '../src/update.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const orcaTeam = { name: 'QA', prefix: 'QA Dev' }
const target = 'orca'
const selection = { target, teamName: orcaTeam.name, botPrefix: orcaTeam.prefix }
const read = path => readFileSync(path, 'utf8')

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'factory-refresh-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const key of ['HOME', 'PATH']) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
    process.env[key] = home
  }
  assert.equal(homedir(), home)
  const root = join(home, 'project')
  const out = join(home, 'dist')
  mkdirSync(root)
  build(source, out, 'standard', { orcaTeam })
  const botsDir = join(home, '.orca/bots')
  const bots = Object.entries(botMap({}, undefined, orcaTeam)).map(([role, name]) => {
    const dir = join(botsDir, role)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'bot.json'), JSON.stringify({ id: role, name }))
    return { name, role, status: 'ready', id: role }
  })
  const apply = (name, options) => install(root, join(out, name), name, options)
  const bind = () => apply(target, { botsDir, orcaTeam, nativeRoster: { ready: true, orcaTeam, bots } })
  const run = options => update(root, source, options)
  return { home, root, botsDir, bots, apply, bind, run }
}

test('instance checks require the exact active native binding before npm or writes', t => {
  const { home, run, bind, apply, root, botsDir } = fixture(t)
  const latest = { ...selection, latest: true }
  apply(target, { orcaTeam })
  assert.throws(() => run(latest), /机器人 ID/)
  apply(target, { orcaTeam, botsDir })
  for (const options of [latest, { target }, undefined]) {
    assert.throws(() => run(options), /机器人 ID.*factory bots --native.*factory install orca --bots --wait/)
  }
  bind()
  const receipt = join(root, '.factory/installs/orca.json')
  const before = read(receipt)
  assert.throws(() => run({ ...latest, target: undefined }), /仅适用/)
  assert.throws(() => run({ ...latest, teamName: 'qa' }), /--team-name/)
  assert.throws(() => run({ ...latest, botPrefix: '' }), /--bot-prefix/)
  assert.throws(() => run({ ...latest, botPrefix: 'QA' }), /--bot-prefix/)
  assert.equal(run({ ...latest, dryRun: true }).network, false)
  assert.equal(read(receipt), before)
  assert.equal(existsSync(join(home, 'npm')), false)
  const changed = JSON.parse(before)
  changed.previousBindings = [{ ...changed }]
  writeFileSync(receipt, JSON.stringify(changed))
  assert.throws(() => run(latest), /历史绑定/)
})

test('in-place refresh reports changed native files without plugin activation or bot reconstruction', t => {
  const { botsDir, bots, apply, bind, run, root } = fixture(t)
  bind()
  apply('codex')
  apply('dsh')
  const id = join(botsDir, 'build/bot.json')
  const before = read(id)
  rmSync(join(botsDir, 'build/skills/standard-factory/SKILL.md'))
  rmSync(join(root, '.codex/agents/build.toml'))
  rmSync(join(root, '.factory/tools/dsh/skills/standard-dsh-build/SKILL.md'))
  const [preview] = run({ ...selection, dryRun: true }).results
  assert.deepEqual(preview.refresh.bots.sort(), bots.map(b => b.name).sort())
  assert.equal(preview.refresh.botFilesChanged, 1)
  const info = Object.fromEntries(run().results.map(item => [item.target, item.refresh]))
  assert.equal(info.orca.botFilesChanged, 1)
  assert.equal(info.codex.agentFilesChanged, 1)
  assert.equal(info.dsh.skillFilesChanged, 1)
  assert.ok(Object.values(info).every(item => item.activationRequested === false))
  assert.equal(read(id), before)
  assert.deepEqual(run(selection).results[0].changed, [])
})

test('latest passes selectors and activation to the new CLI and refuses a changed ID during download', t => {
  const { home, bind, run, root, apply } = fixture(t)
  bind()
  const receipt = join(root, '.factory/installs/orca.json')
  const trace = join(home, 'trace')
  const npm = `#!${process.execPath}
const fs = require('node:fs')
const dir = 'node_modules/@zlink-cloudtech/software-factory'
fs.mkdirSync(dir + '/bin', { recursive: true })
fs.writeFileSync(dir + '/package.json', JSON.stringify({ name: '@zlink-cloudtech/software-factory', version: '999.0.0' }))
fs.writeFileSync(dir + '/bin/factory.mjs', ${JSON.stringify(`import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(trace)}, JSON.stringify([process.argv.slice(2), process.env.FACTORY_UPDATE_SNAPSHOT]))`)})
`
  const fakeNpm = extra => writeFileSync(join(home, 'npm'), npm + extra, { mode: 0o755 })
  fakeNpm('')
  apply('codex')
  run({ target: 'codex', latest: true, activate: true })
  assert.deepEqual(JSON.parse(read(trace))[0], ['update', 'codex', '--activate'])
  const latest = { ...selection, latest: true }
  run(latest)
  const [args, digest] = JSON.parse(read(trace))
  assert.deepEqual(args, ['update', 'orca', '--team-name=QA', '--bot-prefix=QA Dev'])
  assert.match(digest, /^[a-f0-9]{64}$/)
  rmSync(trace)
  fakeNpm(`const file = ${JSON.stringify(receipt)}
const record = JSON.parse(fs.readFileSync(file))
record.orcaBotIds.build = 'other'
fs.writeFileSync(file, JSON.stringify(record))`)
  assert.throws(() => run(latest), /安装记录已变化/)
  assert.equal(existsSync(trace), false)
})

test('Codex activation is explicit, occurs after project refresh and can be retried', t => {
  const { apply, run, root, home } = fixture(t)
  apply('codex')
  for (const invalid of [undefined, 'orca', 'dsh']) {
    assert.throws(() => run({ target: invalid, activate: true }), /--activate/)
  }
  const options = { target: 'codex', activate: true }
  const file = join(root, '.codex/agents/build.toml')
  const trace = join(root, 'trace')
  const mock = join(home, 'codex')
  writeFileSync(mock, `#!${process.execPath}
const fs = require('node:fs')
if (!fs.existsSync('.codex/agents/build.toml')) process.exit(2)
fs.appendFileSync('trace', process.argv.slice(2, 4).join(' ') + '\\n')
if (!fs.existsSync('retry')) process.exit(1)
`, { mode: 0o755 })
  rmSync(file)
  assert.equal(run({ ...options, dryRun: true }).results[0].activation.dryRun, true)
  assert.equal(run({ ...options, dryRun: true, latest: true }).activation.dryRun, true)
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(trace), false)
  assert.throws(() => run(options), /项目文件已更新.*激活失败.*重试/)
  assert.ok(existsSync(file))
  assert.equal(read(trace), 'plugin marketplace\n')
  writeFileSync(join(root, 'retry'), '')
  const [result] = run(options).results
  assert.deepEqual(result.changed, [])
  assert.equal(result.activation.activated, true)
  assert.equal(read(trace), 'plugin marketplace\nplugin marketplace\nplugin add\n')
})
