import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { ORCA_ROLES } from '../src/contract.mjs'
import { build, targets } from '../src/build.mjs'
import { checkBots, install } from '../src/install.mjs'
import { sharedSkillFiles } from '../src/shared-skills.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const script = 'skills/factory-skill-creator/scripts/init_skill.py'
const assets = [script, 'skills/factory-spec/references/drafter.md', 'skills/factory-spec/references/clarifier.md',
  'skills/factory-spec/references/checker.md', 'skills/factory-spec/references/types.md', 'skills/factory-mcp-builder/reference/evaluation.md',
  'skills/factory-readme-creator/LICENSE.txt', 'skills/factory-docs/SKILL.md']

test('all factory skill sources are in the native distribution allowlist', () => {
  const sources = readdirSync(join(source, 'skills')).filter(name => name.startsWith('factory-')).sort()
  const distributed = sharedSkillFiles().filter(f => /^skills\/[^/]+\/SKILL\.md$/.test(f.path))
  assert.deepEqual(distributed.map(f => f.path.split('/')[1]).sort(), sources)
  for (const { path, content } of distributed) {
    assert.equal(/^name: (.+)$/m.exec(content.toString())?.[1], path.split('/')[1])
  }
})

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'factory-shared-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('all targets share byte-identical attachments from the CLI and reject linked sources', t => {
  const root = temp(t)
  const out = build(source, join(root, 'dist'))
  for (const { dir } of Object.values(out)) {
    for (const path of assets) assert.deepEqual(readFileSync(join(dir, path)), readFileSync(join(source, path)))
  }
  const copy = join(root, 'skills')
  cpSync(join(source, 'skills'), copy, { recursive: true })
  symlinkSync(join(source, 'teams'), join(copy, 'factory-docs/external'))
  assert.throws(() => sharedSkillFiles(copy), /符号链接/)
})

function native(t) {
  const base = temp(t)
  const root = join(base, 'project')
  const botsDir = join(base, 'bots')
  const home = join(botsDir, 'worker')
  mkdirSync(root)
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'bot.json'), JSON.stringify({ name: 'Worker' }))
  const orcaBots = Object.fromEntries(ORCA_ROLES.map(role => [role, 'Worker']))
  const apply = options => install(root, join(base, 'dist/orca'), 'orca', { botsDir, orcaBots, ...options })
  const pack = filter => build(source, join(base, 'dist'), 'standard', {
    targets: { orca: ctx => targets.orca(ctx).filter(filter) }
  })
  pack(() => true)
  return { root, botsDir, home, apply, pack }
}

test('Orca preflights all attachments, detects drift and never replaces foreign files', t => {
  const { root, botsDir, home, apply } = native(t)
  const file = join(home, script)
  mkdirSync(join(home, 'skills/factory-skill-creator/scripts'), { recursive: true })
  writeFileSync(file, 'foreign')
  assert.throws(() => apply(), /拒绝覆盖/)
  assert.ok(!existsSync(join(root, '.factory')))
  rmSync(file)
  symlinkSync(join(source, script), file)
  assert.throws(() => apply(), /符号链接/)
  rmSync(file)
  apply()
  for (const path of assets) assert.deepEqual(readFileSync(join(home, path)), readFileSync(join(source, path)))
  assert.ok(checkBots(root, botsDir).ok)
  writeFileSync(file, 'local')
  assert.equal(checkBots(root, botsDir).bots[0].status, 'drift')
  assert.throws(() => apply(), /拒绝覆盖/)
  assert.equal(readFileSync(file, 'utf8'), 'local')
})

test('Orca retires only unchanged tracked attachments on native refresh, preserving siblings', t => {
  const { root, botsDir, home, apply, pack } = native(t)
  apply()
  const custom = join(home, 'skills/factory-skill-creator/scripts/custom.py')
  writeFileSync(custom, 'mine')
  pack(file => file.path !== script)
  apply({ botsDir: undefined })
  assert.ok(existsSync(join(home, script)))
  assert.ok(!existsSync(join(root, '.factory/tools/orca', script)))
  assert.ok(checkBots(root, botsDir).ok)
  writeFileSync(join(home, script), 'local')
  assert.throws(() => apply(), /拒绝覆盖/)
  cpSync(join(source, script), join(home, script))
  apply()
  assert.ok(!existsSync(join(home, script)))
  assert.equal(readFileSync(custom, 'utf8'), 'mine')
  assert.ok(checkBots(root, botsDir).ok)
  assert.deepEqual(apply().changed, [])
})
