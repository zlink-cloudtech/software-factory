import { test } from 'node:test'
import { dshPatch } from '../src/adapters/dsh.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
const read = path => readFileSync(path, 'utf8')
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'factory-update-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'project')
  mkdirSync(root)
  const env = { HOME: home, USERPROFILE: home, PATH: home }
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8', timeout: 15000 })
  const json = (...args) => {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  function oldFile(target, key, file = join(root, key), content = 'old') {
    const record = join(root, '.factory/installs', target + '.json')
    const data = JSON.parse(read(record))
    assert.ok(data.hashes[key])
    writeFileSync(file, content)
    data.hashes[key] = createHash('sha256').update(content).digest('hex')
    writeJson(record, data)
  }
  return { home, root, run, json, oldFile }
}

test('update agents aliases the legacy command and rejects ambiguous targets', t => {
  const { run, json } = fixture(t)
  json('install', 'codex')
  json('install', 'dsh', '--project-only')
  for (const args of [[], ['codex'], ['dsh', '--latest']]) {
    assert.deepEqual(json('update', 'agents', ...args, '--dry-run'), json('update', ...args, '--dry-run'))
  }
  assert.equal(run('update', 'agents', 'unknown').status, 2)
  assert.equal(run('update', 'codex', 'dsh').status, 2)
  assert.equal(run('update', 'agents', 'codex', 'dsh').status, 2)
  assert.match(run('update', 'agents', 'codex', '--team-name', 'QA').stderr, /仅适用于/)
  assert.match(run('update', 'agents', '--bot-prefix', 'QA').stderr, /仅适用于/)
  assert.match(run('update', 'agents', 'dsh', '--activate').stderr, /--activate/)
  assert.match(run('update', 'agents', '--activate').stderr, /--activate/)
  const [codex] = json('update', 'agents', 'codex', '--activate', '--dry-run').results
  assert.equal(codex.activation.dryRun, true)
})

test('only installed targets are updated, with full preflight and no plugin activation', t => {
  const { root, run, json, oldFile } = fixture(t)
  assert.match(run('update').stderr, /factory install/)
  assert.equal(run('update', 'unknown').status, 2)
  assert.equal(run('update', '--takeover').status, 2)
  assert.equal(existsSync(join(root, '.factory')), false)
  writeFileSync(join(root, 'AGENTS.md'), 'mine')
  json('install', 'codex')
  json('install', 'dsh', '--project-only')
  assert.match(run('update', 'orca').stderr, /factory install orca/)
  const key = '.factory/tools/codex/workflow.json'
  oldFile('codex', key)
  const preview = json('update', '--dry-run')
  assert.deepEqual(preview.results.map(r => r.target).sort(), ['codex', 'dsh'])
  assert.ok(preview.results.find(r => r.target === 'codex').changed.includes(key))
  assert.equal(read(join(root, key)), 'old')
  const edited = join(root, '.factory/tools/dsh/workflow.json')
  writeFileSync(edited, 'local edits')
  assert.match(run('update').stderr, /拒绝覆盖/)
  assert.equal(read(join(root, key)), 'old')
  assert.equal(json('update', 'codex').results.length, 1)
  assert.notEqual(read(join(root, key)), 'old')
  assert.equal(read(edited), 'local edits')
  assert.equal(read(join(root, 'AGENTS.md')), 'mine')
  assert.deepEqual(json('update', 'codex').results[0].changed, [])
  assert.equal(existsSync(join(root, 'dist')), false)
})

test('DSH upgrades a managed skills-only patch in place and preserves local edits', t => {
  const { root, run, json, oldFile } = fixture(t)
  json('install', 'dsh', '--project-only')
  const key = '.factory/tools/dsh/cordis.patch.yml'
  const file = join(root, key)
  const legacy = dshPatch('standard')
  oldFile('dsh', key, file, legacy)
  const refresh = (...args) => json('update', 'agents', 'dsh', ...args).results[0]
  assert.ok(refresh('--dry-run').changed.includes(key))
  assert.equal(read(file), legacy)
  assert.ok(refresh().changed.includes(key))
  assert.ok(read(file).startsWith(legacy))
  assert.match(read(file), /@deepseek-ai\/dsh-agent-preset/)
  assert.deepEqual(refresh().changed, [])
  writeFileSync(file, 'local changes')
  assert.match(run('update', 'agents', 'dsh').stderr, /拒绝覆盖/)
  assert.equal(read(file), 'local changes')
})

test('project-only Orca retains the instance and does not require HOME bots', t => {
  const { json, run } = fixture(t)
  json('install', 'orca', '--team-name', 'One', '--bot-prefix', 'Test', '--project-only')
  const [result] = json('update').results
  assert.deepEqual(result.orcaTeam, { name: 'One', prefix: 'Test' })
  assert.deepEqual(result.changed, [])
  assert.equal(json('bots').scope, 'project')
  assert.match(run('update', 'agents', 'orca', '--team-name', 'One').stderr, /未绑定/)
})

test('project-only six-role receipts gain the tech projection without binding an ID', t => {
  const { root, json } = fixture(t)
  json('install', 'orca', '--team-name', 'Legacy', '--project-only')
  const receipt = join(root, '.factory/installs/orca.json')
  const old = JSON.parse(read(receipt))
  delete old.projectBots.tech
  for (const file of ['SKILL.md', 'SOUL.md']) {
    const key = '.factory/tools/orca/bots/tech/' + file
    delete old.hashes[key]
    rmSync(join(root,key))
  }
  writeJson(receipt, old)
  const [preview] = json('update', 'orca', '--dry-run').results
  assert.ok(preview.changed.includes('.factory/tools/orca/bots/tech/SKILL.md'))
  assert.deepEqual(JSON.parse(read(receipt)),old)
  assert.deepEqual(json('update', 'orca').results[0].changed, preview.changed)
  const current = JSON.parse(read(receipt))
  assert.equal(current.projectBots.tech, 'Legacy Tech Planner')
  assert.equal(current.orcaBotIds, undefined)
  assert.equal(json('bots').ok, true)
})

test('an older global CLI does not downgrade a newer installed bundle', t => {
  const { root, json, run } = fixture(t)
  json('install', 'codex')
  const key = '.factory/tools/codex/manifest.json'
  const file = join(root, key)
  const receipt = join(root, '.factory/installs/codex.json')
  const record = JSON.parse(read(receipt))
  writeJson(file, { ...JSON.parse(read(file)), version: '999.0.0' })
  record.hashes[key] = createHash('sha256').update(read(file)).digest('hex')
  writeJson(receipt, record)
  assert.match(run('update').stderr, /拒绝降级/)
  assert.equal(JSON.parse(read(file)).version, '999.0.0')
})

function withBots(t, prefix = 'QA') {
  const context = fixture(t)
  const { home, run, json } = context
  json('install', 'orca', '--team-name', 'QA', '--bot-prefix', prefix, '--project-only')
  const bots = Object.entries(json('workflow').bots).map(([id, name]) => ({ id, name }))
  const dir = join(home, '.orca/bots')
  for (const bot of bots) {
    mkdirSync(join(dir, bot.id), { recursive: true })
    writeJson(join(dir, bot.id, 'bot.json'), bot)
    writeFileSync(join(dir, bot.id, 'SOUL.md'), 'personal')
  }
  const roster = JSON.stringify({ ok: true, result: { bots } })
  writeFileSync(join(home, 'orca'), '#!' + process.execPath + '\nconsole.log(' + JSON.stringify(roster) + ')\n', { mode: 0o755 })
  // No group database in this fixture. The seven bindings are still durable.
  const binding = run('install', 'orca', '--bots', '--wait')
  assert.equal(binding.status, 1)
  assert.equal(JSON.parse(binding.stdout).group.status, 'pending')
  return { ...context, dir }
}

test('six pinned identities require a fresh instance even if a same-name tech bot exists', t => {
  const { dir, root, json, run } = withBots(t)
  const receipt = join(root, '.factory/installs/orca.json')
  const old = JSON.parse(read(receipt))
  delete old.orcaBots.tech
  delete old.orcaBotIds.tech
  old.skillsOnlyBots = old.skillsOnlyBots.filter(name => name !== 'QA Tech Planner')
  for (const key of Object.keys(old.hashes)) {
    if (key.startsWith('bot/QA Tech Planner/')) delete old.hashes[key]
  }
  writeJson(receipt, old)
  const skill = join(dir, 'tech/skills/standard-factory/SKILL.md')
  writeFileSync(skill, 'unbound bot')
  for (const args of [
    ['bots'], ['bots','--native'], ['group','--dry-run'], ['install','orca','--bots','--wait'],
    ['install','orca','--setup'], ['update','orca'], ['update','orca','--latest','--dry-run']
  ]) {
    const result = run(...args)
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, /旧六岗.*tech.*--setup.*--team-name.*--bot-prefix/)
    assert.deepEqual(JSON.parse(read(receipt)), old)
    assert.equal(read(skill), 'unbound bot')
  }
  const options = ['--team-name','New Team','--bot-prefix','New']
  const preview = json('install','orca','--setup','--dry-run',...options)
  assert.ok(preview.setup.bots.some(b => b.role === 'tech' && b.name === 'New Tech Planner'))
  assert.deepEqual(JSON.parse(read(receipt)), old)
  json('install','orca','--project-only',...options)
  const current = JSON.parse(read(receipt))
  assert.equal(current.orcaBotIds, undefined)
  assert.deepEqual(current.previousBindings[0].orcaBotIds, old.orcaBotIds)
  assert.match(run('install','orca','--team-name','QA','--bots').stderr,/旧六岗/)
  assert.deepEqual(JSON.parse(read(receipt)), current)
  assert.equal(read(skill), 'unbound bot')
})

test('update checks the exact Orca name and prefix before download or writes', t => {
  const { dir, run, json, oldFile } = withBots(t, 'QA Dev')
  const name = ['--team-name', 'QA']
  const prefix = ['--bot-prefix', 'QA Dev']
  const key = 'bot/QA Dev Builder/SKILL.md'
  const skill = join(dir, 'build/skills/standard-factory/SKILL.md')
  oldFile('orca', key, skill)
  for (const args of [name, prefix, [...name, ...prefix]]) {
    assert.ok(json('update', 'agents', 'orca', ...args, '--dry-run').results[0].changed.includes(key))
  }
  for (const args of [['--team-name', ' QA '], ['--bot-prefix', ''], [...name, '--bot-prefix', 'Other']]) {
    assert.match(run('update', 'agents', 'orca', ...args, '--latest').stderr, /不匹配/)
    assert.equal(read(skill), 'old')
  }
  for (const command of [['update', 'agents', 'orca'], ['update', 'orca']]) {
    for (const args of [['--team-name=Wrong', ...name], ['--bot-prefix=Wrong', ...prefix], [...prefix, ...prefix]]) {
      const result = run(...command, ...args)
      assert.equal(result.status, 2)
      assert.match(result.stderr, /不可重复指定/)
      assert.equal(read(skill), 'old')
    }
  }
  assert.ok(json('update', 'orca', ...name, ...prefix).results[0].changed.includes(key))
  assert.notEqual(read(skill), 'old')
})

for (const managed of [false, true]) {
  test('native update preserves pinned IDs and ' + (managed ? 'refreshes owned identities' : 'keeps personal identities'), t => {
    const { dir, root, run, json, oldFile } = withBots(t)
    if (managed) json('install', 'orca', '--takeover')
    const bot = join(dir, 'build')
    const skill = join(bot, 'skills/standard-factory/SKILL.md')
    const soul = join(bot, 'SOUL.md')
    const key = 'bot/QA Builder/'
    const original = read(soul)
    oldFile('orca', key + 'SKILL.md', skill)
    if (managed) oldFile('orca', key + 'SOUL.md', soul)
    assert.ok(json('update', '--dry-run').results[0].changed.includes(key + 'SKILL.md'))
    assert.equal(read(skill), 'old')
    const id = join(bot, 'bot.json')
    const originalId = read(id)
    writeJson(id, { id: 'replacement', name: 'QA Builder' })
    assert.match(run('update').stderr, /factory bots/)
    assert.equal(read(skill), 'old')
    writeFileSync(id, originalId)
    const [result] = json('update').results
    assert.equal(result.changed.includes(key + 'SOUL.md'), managed)
    assert.equal(read(soul), original)
    assert.notEqual(read(skill), 'old')
    assert.equal(read(id), originalId)
    assert.equal(JSON.parse(read(join(root, '.factory/installs/orca.json'))).orcaBotIds.build, 'build')
    assert.equal(json('bots').ok, true)
    assert.deepEqual(json('update').results[0].changed, [])
    const shared = join(bot, 'skills/factory-docs/SKILL.md')
    rmSync(shared)
    assert.equal(run('bots').status, 1)
    json('update')
    assert.equal(existsSync(shared), true)
    writeFileSync(shared, 'my edits')
    assert.match(run('update').stderr, /拒绝覆盖/)
    assert.equal(read(shared), 'my edits')
  })
}

test('rejects linked or malformed receipts before changes', t => {
  const { home, root, run, json } = fixture(t)
  json('install', 'codex')
  const receipt = join(root, '.factory/installs/codex.json')
  writeFileSync(receipt, 'invalid-private-data')
  assert.match(run('update').stderr, /安装记录无效/)
  assert.doesNotMatch(run('update').stderr, /private-data/)
  rmSync(receipt)
  symlinkSync(join(home, 'unknown'), receipt)
  assert.match(run('update').stderr, /链接/)
})

test('latest preview is offline and an explicit newer release runs once from an isolated prefix', t => {
  const { home, root, json, run } = fixture(t)
  json('install', 'codex')
  assert.equal(json('update', '--latest', '--dry-run').network, false)
  assert.match(run('update', '--latest').stderr, /npmjs/)
  const npm = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
if (!args.includes('--ignore-scripts') || args.at(-1) !== '@zlink-cloudtech/software-factory@latest') process.exit(2)
const dir = 'node_modules/@zlink-cloudtech/software-factory'
fs.mkdirSync(dir + '/bin', { recursive: true })
fs.writeFileSync(dir + '/package.json', JSON.stringify({ name: '@zlink-cloudtech/software-factory', version: '999.0.0' }))
fs.writeFileSync(dir + '/bin/factory.mjs', 'console.log(JSON.stringify({ args: process.argv.slice(2), path: process.argv[1] }))')
`
  writeFileSync(join(home, 'npm'), npm, { mode: 0o755 })
  const result = json('update', 'codex', '--latest')
  assert.deepEqual(result.args, ['update', 'codex'])
  assert.ok(!result.path.startsWith(root))
  assert.equal(existsSync(result.path), false)
  assert.equal(existsSync(join(root, 'node_modules')), false)
})
