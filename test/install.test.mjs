import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { checkBots, install } from '../src/install.mjs'

function write(base, name, text) {
  const file = join(base, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const read = (base, name) => readFileSync(join(base, name), 'utf8')
const command = 'factory run --watch'

function seal(source, target, team = 'standard') {
  const files = readdirSync(source, { recursive: true })
    .filter(name => name !== 'manifest.json' && statSync(join(source, name)).isFile())
    .map(path => ({ path, sha256: createHash('sha256').update(read(source, path)).digest('hex') }))
  write(source, 'manifest.json', JSON.stringify({ generator: 'software-factory', format: 1, team, target, files }))
}

function fixture(t, team = 'standard') {
  const dir = mkdtempSync(join(tmpdir(), 'factory-install-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const [source, root, botsDir] = ['source', "project with ' spaces", 'bots'].map(part => {
    const folder = join(dir, part)
    mkdirSync(folder)
    return folder
  })
  write(source, 'workflow.json', '{}')
  write(source, '.codex-plugin/plugin.json', JSON.stringify({ name: 'factory-' + team }))
  write(source, 'teams/' + team + '.json', '{}')
  write(source, 'AGENTS.md', 'factory status')
  write(source, 'orca.yaml', 'scripts:\n  run: ' + command)
  write(source, '.codex/agents/review.toml', 'name = "review"')
  write(source, '.agents/skills/' + team + '-factory/SKILL.md', '---\nname: old\n---\n' + command)
  for (const [role, title] of Object.entries({ coordinator: 'Coordinator', spec: 'Planner', tech: 'Tech Planner', build: 'Builder', review: 'Inspector', repair: 'Fixer', approve: 'Approver' })) {
    write(source, 'bots/' + role + '/SKILL.md', '---\nname: ' + role + '\n---\nRole ' + role)
    write(source, 'bots/' + role + '/SOUL.md', 'Duty ' + role)
    write(botsDir, role + '/bot.json', JSON.stringify({ name: 'Factory ' + title }))
    write(botsDir, role + '/SOUL.md', title)
  }
  seal(source, 'codex', team)
  return { source, root, botsDir }
}

test('previews, installs side by side, upgrades owned plugin, refuses local edits before writing', t => {
  const { root, source } = fixture(t)
  const preview = install(root, source, 'codex', { dryRun: true })
  assert.deepEqual(readdirSync(root), [])
  assert.deepEqual(preview.changed, install(root, source, 'codex').changed)
  assert.deepEqual(install(root, source, 'codex').changed, [])
  assert.equal(read(root, '.codex/agents/review.toml'), 'name = "review"')
  assert.equal(read(root, 'AGENTS.md'), 'factory status')
  assert.equal(preview.command, 'factory')
  const catalog = JSON.parse(read(root, '.agents/plugins/marketplace.json'))
  assert.deepEqual(catalog, {
    name: 'software-factory',
    plugins: [{
      name: 'factory-standard', source: { source: 'local', path: './.factory/tools/codex' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Developer Tools'
    }]
  })
  const [plugin] = catalog.plugins
  assert.equal(JSON.parse(read(root, plugin.source.path + '/.codex-plugin/plugin.json')).name, plugin.name)
  seal(source, 'dsh')
  install(root, source, 'dsh')
  seal(source, 'orca')
  install(root, source, 'orca')
  for (const target of ['orca', 'dsh', 'codex']) {
    seal(source, target)
    const skill = read(root, '.agents/skills/standard-factory-' + target + '/SKILL.md')
    assert.ok(skill.includes(command))
    for (const folder of ['bin','src']) assert.ok(!existsSync(join(root, '.factory/tools', target, folder)))
    assert.deepEqual(install(root, source, target).changed, [])
  }
  assert.ok(read(root, 'orca.yaml').includes(command))
  write(source, 'workflow.json', '{"version":2}')
  assert.throws(() => install(root, source, 'codex'), /校验失败/)
  seal(source, 'codex')
  install(root, source, 'codex')
  assert.equal(read(root, '.factory/tools/codex/workflow.json'), '{"version":2}')
  write(source, 'workflow.json', '{"version":3}')
  seal(source, 'codex')
  write(root, '.codex/agents/review.toml', 'local change')
  assert.throws(() => install(root, source, 'codex'), /拒绝覆盖/)
  assert.equal(read(root, '.factory/tools/codex/workflow.json'), '{"version":2}')
  assert.equal(read(root, '.codex/agents/review.toml'), 'local change')
})

test('preserves project instructions, maps only explicitly requested Orca bots, protects their files', t => {
  const { root, source, botsDir } = fixture(t)
  write(root, 'AGENTS.md', 'existing')
  write(root, 'orca.yaml', 'custom')
  seal(source, 'orca')
  const result = install(root, source, 'orca')
  assert.deepEqual(result.kept, ['AGENTS.md', 'orca.yaml'])
  assert.equal(read(root, 'AGENTS.md'), 'existing')
  assert.equal(read(root, 'orca.yaml'), 'custom')
  const file = 'skills/standard-factory/SKILL.md'
  assert.ok(!existsSync(join(botsDir, 'build', file)))
  assert.throws(() => install(root, source, 'dsh', { botsDir }), /--bots/)
  install(root, source, 'orca', { botsDir })
  assert.deepEqual(install(root, source, 'orca', { botsDir }).changed, [])
  for (const role of ['coordinator', 'spec', 'tech', 'build', 'review', 'repair', 'approve']) {
    const body = read(botsDir, role + '/' + file)
    assert.ok(body.includes('Role ' + role))
    assert.ok(body.includes(root))
    assert.match(body, /repair 和 approve.*approve 仅供人工按需整理证据，无审批权/)
  }
  assert.equal(read(botsDir, 'build/SOUL.md'), 'Builder')
  write(botsDir, 'build/' + file, 'my custom skill')
  assert.throws(() => install(root, source, 'orca', { botsDir }), /拒绝覆盖/)
})

test('rejects traversal and symlinks on both sides and never modifies a partial team', t => {
  const { root, source, botsDir } = fixture(t)
  assert.throws(() => install(root, source, '../dsh'), /无效/)
  assert.throws(() => install(root, source, 'dsh', { teamName: '../../' }), /无效/)
  rmSync(join(botsDir, 'review/bot.json'))
  seal(source, 'orca')
  assert.throws(() => install(root, source, 'orca', { botsDir }), /缺少 Orca/)
  assert.deepEqual(readdirSync(root), [])
  symlinkSync(botsDir, join(root, '.agents'))
  seal(source, 'dsh')
  assert.throws(() => install(root, source, 'dsh'), /符号链接/)
  assert.ok(!existsSync(join(botsDir, 'skills')))
  rmSync(join(root, '.agents'))
  rmSync(join(source, 'workflow.json'))
  symlinkSync(botsDir, join(source, 'workflow.json'))
  assert.throws(() => install(root, source, 'dsh'), /符号链接/)
  assert.deepEqual(readdirSync(root), [])
})

test('custom team and project bindings merge shared roles and preserve the exact offline roster', t => {
  const teamName = 'billing'
  const { root, source, botsDir } = fixture(t, teamName)
  write(source, 'teams/billing.json', JSON.stringify({ bots: { repair: 'Factory Builder', approve: 'Unused' } }))
  seal(source, 'orca', teamName)
  const options = { botsDir, teamName, orcaBots: { approve: 'Factory Coordinator' }, takeover: true }
  const result = install(root, source, 'orca', options)
  assert.equal(result.backups.length, 5)
  assert.ok(result.backups.every(path => path.includes('.billing-factory-SOUL.')))
  assert.deepEqual(install(root, source, 'orca', options).changed, [])
  const record = JSON.parse(read(root, '.factory/installs/orca.json'))
  assert.equal(record.orcaBots.repair, record.orcaBots.build)
  assert.equal(record.orcaBots.approve, record.orcaBots.coordinator)
  for (const [primary, secondary] of [['build','repair'], ['coordinator','approve']]) {
    const soul = read(botsDir, primary + '/SOUL.md')
    const skill = read(botsDir, primary + '/skills/billing-factory/SKILL.md')
    for (const role of [primary, secondary]) {
      assert.ok(skill.includes('Role ' + role))
      assert.ok(soul.includes('Duty ' + role))
    }
    assert.deepEqual(readdirSync(join(botsDir, secondary)).sort(), ['SOUL.md','bot.json'])
  }
  assert.ok(checkBots(root, botsDir).ok)
  assert.equal(checkBots(root, botsDir).bots.length, 5)
  assert.deepEqual(install(root, source, 'orca', {teamName}).changed, [])
  assert.ok(checkBots(root, botsDir).ok)
  write(botsDir, 'coordinator/skills/billing-factory/SKILL.md', 'edited')
  assert.equal(checkBots(root, botsDir).ok, false)
  assert.throws(() => install(root, source, 'orca', options), /拒绝覆盖/)
})

test('DSH role skills stay inside the plugin and only the shared entry is projected', t => {
  const { root, source } = fixture(t)
  const file = 'skills/standard-dsh-build/SKILL.md'
  const installed = '.factory/tools/dsh/' + file
  write(source, file, command)
  seal(source, 'dsh')
  install(root, source, 'dsh')
  assert.equal(read(root, installed), command)
  assert.deepEqual(readdirSync(join(root, '.agents/skills')), ['standard-factory-dsh'])
  assert.deepEqual(install(root, source, 'dsh').changed, [])
  write(root, installed, 'edited')
  assert.throws(() => install(root, source, 'dsh'), /拒绝覆盖/)
})

test('Codex keeps existing catalogs, including same-name entries, and still installs agents', t => {
  const { root, source } = fixture(t)
  const catalog = '.agents/plugins/marketplace.json'
  const existing = JSON.stringify({ name:'personal', plugins:[{ name:'factory-standard' }] })
  write(root, catalog, existing)
  const result = install(root, source, 'codex')
  assert.ok(result.kept.includes(catalog))
  assert.equal(read(root, catalog), existing)
  assert.equal(read(root, '.codex/agents/review.toml'), 'name = "review"')
  assert.ok(!Object.hasOwn(JSON.parse(read(root, '.factory/installs/codex.json')).hashes, catalog))
})

test('a non-native bundle cannot copy the CLI or the factory source into a project', t => {
  const { root, source } = fixture(t)
  for (const name of ['bin/command.mjs', 'src/engine.mjs']) {
    write(source, name, 'source')
    seal(source, 'codex')
    assert.throws(() => install(root, source, 'codex'), /非法发行包路径/)
    assert.deepEqual(readdirSync(root), [])
    rmSync(join(source, name))
  }
})

test('takeover never replaces another team’s managed identity', t => {
  const { source, root, botsDir } = fixture(t)
  seal(source, 'orca')
  write(botsDir, 'review/SOUL.md', '<!-- other-factory:identity -->')
  assert.throws(() => install(root, source, 'orca', { botsDir, takeover: true }), /其他安装/)
  assert.deepEqual(readdirSync(root), [])
  assert.equal(read(botsDir, 'coordinator/SOUL.md'), 'Coordinator')
})

test('upgrade only retires tracked unmodified CLI files and DSH role projections', t => {
  const { root, source } = fixture(t)
  seal(source, 'dsh')
  const record = '.factory/installs/dsh.json'
  const base = '.factory/tools/dsh/'
  const legacy = [base + 'bin/cli.mjs', base + 'src/adapters/native.mjs',
    base + '.agents/skills/standard-dsh-build/SKILL.md', '.agents/skills/standard-dsh-build/SKILL.md']
  const hashes = {}
  for (const name of legacy) {
    write(root, name, 'legacy')
    hashes[name] = createHash('sha256').update('legacy').digest('hex')
  }
  write(root, record, JSON.stringify({version:1, target:'dsh', teamName:'standard', hashes}))
  const custom = '.agents/skills/standard-dsh-build/custom.md'
  write(root, custom, 'mine')
  write(root, legacy.at(-1), 'edited')
  assert.throws(() => install(root, source, 'dsh'), /拒绝覆盖/)
  write(root, legacy.at(-1), 'legacy')
  const preview = install(root, source, 'dsh', {dryRun:true})
  for (const name of legacy) assert.equal(read(root, name), 'legacy')
  assert.deepEqual(install(root, source, 'dsh').changed, preview.changed)
  assert.equal(read(root, custom), 'mine')
  for (const name of [...legacy, base+'bin', base+'src']) {
    assert.ok(!existsSync(join(root, name)))
    assert.ok(!Object.hasOwn(JSON.parse(read(root,record)).hashes, name))
  }
  assert.deepEqual(install(root, source, 'dsh').changed, [])
})
