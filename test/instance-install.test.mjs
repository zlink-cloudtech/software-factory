import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from '../src/build.mjs'
import { botMap } from '../src/contract.mjs'
import { checkBots, install } from '../src/install.mjs'

const first = { name: 'Gateway Factory', prefix: 'Factory' }
const second = { name: 'Billing', prefix: 'Invoice' }
const read = path => readFileSync(path, 'utf8')

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'factory-instance-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'project')
  const botsDir = join(temp, 'bots')
  const out = join(temp, 'dist')
  mkdirSync(root)
  mkdirSync(botsDir)
  build(fileURLToPath(new URL('../', import.meta.url)), out)
  const apply = options => install(root, join(out, 'orca'), 'orca', options)
  const record = () => JSON.parse(read(join(root, '.factory/installs/orca.json')))
  const add = instance => {
    for (const name of Object.values(botMap({}, undefined, instance))) {
      const home = join(botsDir, name)
      mkdirSync(home)
      writeFileSync(join(home, 'bot.json'), JSON.stringify({ name }))
      writeFileSync(join(home, 'SOUL.md'), 'original ' + name)
    }
  }
  return { root, botsDir, apply, record, add }
}

test('instance project installs do not require native bot homes and preserve their own roster', t => {
  const { root, botsDir, apply, record } = fixture(t)
  const preview = apply({ orcaTeam: second, dryRun: true })
  assert.deepEqual(readdirSync(root), [])
  assert.deepEqual(apply({ orcaTeam: second }).changed, preview.changed)
  assert.deepEqual(apply().changed, [])
  assert.deepEqual(record().orcaTeam, second)
  const report = checkBots(root)
  assert.deepEqual(report.orcaTeam, second)
  assert.equal(report.scope, 'project')
  assert.ok(report.ok)
  assert.deepEqual(report.bots.map(bot => bot.name), Object.values(botMap({}, undefined, second)))
  assert.deepEqual(readdirSync(botsDir), [])
  assert.throws(() => apply({ orcaTeam: first, orcaBots: {} }), /orcaTeam.*orcaBots/)
  assert.throws(() => apply({ orcaBots: { review: 'Override' } }), /orcaTeam.*orcaBots/)
})

test('instance changes archive native ownership without writing previous homes and restore only on request', t => {
  const { root, botsDir, apply, record, add } = fixture(t)
  add(first)
  add(second)
  const soul = join(botsDir, 'Factory Builder/SOUL.md')
  const skill = join(botsDir, 'Factory Builder/skills/standard-factory/SKILL.md')
  apply({ botsDir, orcaTeam: first, takeover: true })
  const original = read(soul)
  assert.match(original, /Gateway Factory/)
  assert.match(read(skill), /Gateway Factory/)
  assert.deepEqual(apply().changed, [])
  assert.equal(checkBots(root, botsDir).scope, 'native')
  const hash = record().hashes['bot/Factory Builder/SOUL.md']

  apply({ orcaTeam: second })
  assert.equal(checkBots(root).scope, 'project')
  assert.equal(Object.keys(record().hashes).some(key => key.startsWith('bot/')), false)
  assert.equal(record().previousBindings[0].hashes['bot/Factory Builder/SOUL.md'], hash)
  assert.equal(read(soul), original)
  apply({ botsDir })
  const report = checkBots(root, botsDir)
  assert.deepEqual(report.orcaTeam, second)
  assert.equal(report.scope, 'native')
  assert.ok(report.ok && report.bots.every(bot => bot.name.startsWith('Invoice ') && bot.identity === null))
  assert.equal(read(join(botsDir, 'Invoice Builder/SOUL.md')), 'original Invoice Builder')
  assert.match(read(join(botsDir, 'Invoice Builder/skills/standard-factory/SKILL.md')), /Billing/)

  writeFileSync(soul, 'my edits')
  const before = record()
  assert.throws(() => apply({ botsDir, orcaTeam: first, takeover: true }), /拒绝覆盖/)
  assert.deepEqual(record(), before)
  assert.equal(read(soul), 'my edits')
  apply({ orcaTeam: first })
  assert.equal(checkBots(root).scope, 'project')
  apply({ botsDir })
  assert.equal(checkBots(root, botsDir).ok, false)
  assert.equal(read(soul), 'my edits')
  writeFileSync(soul, original)
  assert.deepEqual(apply({ botsDir, takeover: true }).backups, [])
  assert.ok(checkBots(root, botsDir).ok)
  assert.deepEqual(apply({ botsDir, takeover: true }).changed, [])
  assert.equal(record().previousBindings.length, 1)
  assert.deepEqual(record().previousBindings[0].orcaTeam, second)
})

test('instance names and prefixes cannot be reused by a different team, even after a switch', t => {
  const { apply, record } = fixture(t)
  apply({ orcaTeam: first })
  for (const instance of [first, second]) {
    apply({ orcaTeam: instance })
    const before = record()
    assert.throws(() => apply({ orcaTeam: { name: 'Different', prefix: first.prefix.toLowerCase() } }), /前缀/)
    assert.throws(() => apply({ orcaTeam: { name: first.name, prefix: 'Other' } }), /名称/)
    assert.deepEqual(record(), before)
  }
})

test('old unnamed bot mappings stay archived and never override a new instance', t => {
  const { root, botsDir, apply, record, add } = fixture(t)
  add(first)
  const orcaBots = { ...botMap({}), repair: 'Factory Builder' }
  apply({ botsDir, orcaBots, takeover: true })
  assert.ok(!Object.hasOwn(checkBots(root, botsDir), 'orcaTeam'))
  const prior = record()
  add(second)
  apply({ botsDir, orcaTeam: second })
  const current = record()
  assert.deepEqual(current.previousBindings[0].orcaBots, prior.orcaBots)
  assert.deepEqual(current.orcaBots, botMap({}, undefined, second))
  assert.ok(checkBots(root, botsDir).ok)
  assert.deepEqual(apply({ botsDir }).changed, [])
})

test('damaged historical bindings cannot claim another instance or project files', t => {
  const { root, botsDir, apply, record, add } = fixture(t)
  add(first)
  apply({ orcaTeam: first, botsDir })
  apply({ orcaTeam: second })
  const manifest = join(root, '.factory/installs/orca.json')
  const saved = record()
  const damaged = record()
  damaged.previousBindings[0].orcaBots.review = 'Invoice Inspector'
  writeFileSync(manifest, JSON.stringify(damaged))
  assert.throws(() => apply({ orcaTeam: first, botsDir }), /实例不一致/)
  saved.previousBindings[0].hashes['AGENTS.md'] = 'foreign'
  writeFileSync(manifest, JSON.stringify(saved))
  assert.throws(() => apply({ orcaTeam: first, botsDir }), /机器人路径/)
  assert.deepEqual(record(), saved)
})

function verifiedFixture(t) {
  const f = fixture(t)
  f.add(first)
  const bots = Object.entries(botMap({}, undefined, first)).map(([role, name]) =>
    ({ role, name, id: 'real-' + role, status: 'ready' }))
  const writeBot = (bot, id) => writeFileSync(join(f.botsDir, bot.name, 'bot.json'), JSON.stringify({ name: bot.name, id }))
  for (const bot of bots) writeBot(bot, bot.id)
  const nativeRoster = { ready: true, orcaTeam: first, bots }
  const options = { orcaTeam: first, botsDir: f.botsDir, nativeRoster }
  return { ...f, bots, writeBot, nativeRoster, options }
}

test('verified installation rejects stale same-name homes and duplicate IDs before writing any files', t => {
  const { root, botsDir, apply, options, bots, writeBot, nativeRoster } = verifiedFixture(t)
  const wrong = bots.at(-1)
  for (const id of ['stale-' + wrong.role, bots[0].id, undefined]) {
    writeBot(wrong, id)
    assert.throws(() => apply(options), /ID/)
    assert.deepEqual(readdirSync(root), [])
    for (const bot of bots) assert.deepEqual(readdirSync(join(botsDir, bot.name)).sort(), ['SOUL.md', 'bot.json'])
  }
  writeBot(wrong, wrong.id)
  for (const bad of [
    { ready: false }, { orcaTeam: second }, { bots: bots.slice(1) },
    ...[{ id: bots[1].id }, { role: bots[1].role }, { name: bots[1].name }, { status: 'paused' }]
      .map(change => ({ bots: [{ ...bots[0], ...change }, ...bots.slice(1)] })),
  ]) {
    assert.throws(() => apply({ ...options, nativeRoster: { ...nativeRoster, ...bad } }), /名单|ID/)
    assert.deepEqual(readdirSync(root), [])
  }
  const duplicate = join(botsDir, 'unrelated')
  mkdirSync(duplicate)
  writeFileSync(join(duplicate, 'bot.json'), JSON.stringify({ name: 'Other', id: wrong.id }))
  assert.throws(() => apply(options), /ID/)
  assert.deepEqual(readdirSync(root), [])
})

test('saved native IDs protect offline checks, ordinary rebinding and restored instances', t => {
  const { root, botsDir, apply, options, bots, writeBot, record } = verifiedFixture(t)
  apply(options)
  assert.ok(checkBots(root, botsDir).ok)
  assert.deepEqual(record().orcaBotIds, Object.fromEntries(bots.map(bot => [bot.role, bot.id])))
  assert.deepEqual(apply({ botsDir }).changed, [])
  const replacement = bots.find(bot => bot.role === 'build')
  writeBot(replacement, 'changed-id')
  const report = checkBots(root, botsDir)
  assert.equal(report.ok, false)
  assert.equal(report.bots.find(bot => bot.name === replacement.name).status, 'id-mismatch')
  assert.throws(() => apply({ botsDir }), /ID/)
  replacement.id = 'changed-id'
  assert.throws(() => apply(options), /ID/)
  apply({ orcaTeam: second })
  assert.equal(record().orcaBotIds, undefined)
  assert.throws(() => apply({ botsDir, orcaTeam: first }), /ID/)
  writeBot(replacement, 'real-build')
  apply({ botsDir, orcaTeam: first })
  assert.ok(checkBots(root, botsDir).ok)
  assert.equal(record().orcaBotIds.build, 'real-build')
})

test('offline verification and takeover reject case variants of managed names', t => {
  const { root, botsDir, apply, add } = fixture(t)
  add(first)
  apply({ orcaTeam:first, botsDir })
  const home = join(botsDir,'historical')
  mkdirSync(home)
  writeFileSync(join(home,'bot.json'),JSON.stringify({ name:'factory builder' }))
  assert.equal(checkBots(root,botsDir).bots.find(b=>b.name==='Factory Builder').status,'duplicate')
  assert.throws(()=>apply({ botsDir, takeover:true }),/重复/)
  assert.equal(read(join(botsDir,'Factory Builder','SOUL.md')), 'original Factory Builder')
})
