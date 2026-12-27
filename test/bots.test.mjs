import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const bin = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
const sha = text => createHash('sha256').update(text).digest('hex')
const NAMES = ['Legacy PO', 'Legacy Architect', 'Legacy Developer', 'Legacy Reviewer']
const DIRS = ['po', 'architect', 'developer', 'reviewer']

const write = (base, name, text) => {
  const file = join(base, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

// Unique marker per file so any leak of raw file contents into stdout/stderr is caught.
const fixture = t => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-bots-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const project = join(dir, 'project')
  const botsDir = join(home, '.orca', 'bots')
  mkdirSync(botsDir, { recursive: true })
  mkdirSync(project, { recursive: true })
  const hashes = {}
  const markers = []
  NAMES.forEach((name, i) => {
    const bot = join(botsDir, DIRS[i])
    const soul = `SOUL-MARKER-${i}-身份内容\n`
    const skill = `SKILL-MARKER-${i}-技能内容\n`
    const botJson = JSON.stringify({ name, marker: `BOTJSON-MARKER-${i}` }) + '\n'
    write(bot, 'bot.json', botJson)
    write(bot, 'SOUL.md', soul)
    write(bot, 'skills/legacy-factory/SKILL.md', skill)
    hashes[`bot/${name}/SOUL.md`] = sha(soul)
    hashes[`bot/${name}/SKILL.md`] = sha(skill)
    markers.push(soul.trim(), skill.trim(), `BOTJSON-MARKER-${i}`)
  })
  const record = { version: 1, target: 'orca', teamName: 'legacy', hashes }
  write(project, '.factory/installs/orca.json', JSON.stringify(record, null, 2) + '\n')
  markers.push('"bot/Legacy PO/SOUL.md"')
  return { dir, home, project, botsDir, markers }
}

const run = (f, ...args) =>
  spawnSync(process.execPath, [bin, ...args], {
    cwd: f.project,
    encoding: 'utf8',
    env: { ...process.env, HOME: f.home, USERPROFILE: f.home },
  })

// Snapshot every file under home and project so read-only behavior can be asserted.
const snapshot = root => {
  const out = {}
  for (const name of readdirSync(root, { recursive: true })) {
    const path = join(root, name)
    const info = lstatSync(path)
    if (info.isFile()) out[name] = readFileSync(path, 'utf8')
    else out[name] = info.isDirectory() ? 'dir' : 'other'
  }
  return out
}

const assertNoLeak = (f, result) => {
  for (const marker of f.markers) {
    assert.ok(!result.stdout.includes(marker), `stdout leaked ${marker}`)
    assert.ok(!result.stderr.includes(marker), `stderr leaked ${marker}`)
  }
}

const assertReadOnly = (f, before, result) => {
  assert.deepEqual(snapshot(f.home), before.home)
  assert.deepEqual(snapshot(f.project), before.project)
  assertNoLeak(f, result)
}

test('help lists factory bots', t => {
  const f = fixture(t)
  const r = spawnSync(process.execPath, [bin, 'help'], { cwd: f.project, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /factory bots/)
})

test('legacy roster inferred from paired hashes exits 0 with ok true', t => {
  const f = fixture(t)
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 0, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.scope, 'native')
  assert.deepEqual(report.bots.map(b => b.name), NAMES)
  for (const bot of report.bots) {
    assert.deepEqual(bot, { name: bot.name, status: 'ok', identity: true, skill: true })
  }
  assertReadOnly(f, before, r)
})

test('missing bot.json is reported as missing', t => {
  const f = fixture(t)
  rmSync(join(f.botsDir, 'reviewer/bot.json'))
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, false)
  assert.deepEqual(report.bots[3], { name: 'Legacy Reviewer', status: 'missing', identity: false, skill: false })
  for (const bot of report.bots.slice(0, 3)) assert.equal(bot.status, 'ok')
  assertReadOnly(f, before, r)
})

test('duplicate bot names are reported without throwing', t => {
  const f = fixture(t)
  const dup = join(f.botsDir, 'po-copy')
  write(dup, 'bot.json', JSON.stringify({ name: 'Legacy PO' }))
  write(dup, 'SOUL.md', 'DUP-SOUL-MARKER\n')
  f.markers.push('DUP-SOUL-MARKER')
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, false)
  assert.equal(report.bots.length, 4)
  assert.deepEqual(report.bots[0], { name: 'Legacy PO', status: 'duplicate', identity: false, skill: false })
  for (const bot of report.bots.slice(1)) assert.equal(bot.status, 'ok')
  assertReadOnly(f, before, r)
})

test('changed SOUL.md is identity drift', t => {
  const f = fixture(t)
  write(join(f.botsDir, 'architect'), 'SOUL.md', 'EDITED-SOUL-MARKER\n')
  f.markers.push('EDITED-SOUL-MARKER')
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, false)
  assert.deepEqual(report.bots[1], { name: 'Legacy Architect', status: 'drift', identity: false, skill: true })
  assert.equal(report.bots[0].status, 'ok')
  assertReadOnly(f, before, r)
})

test('changed SKILL.md is skill drift', t => {
  const f = fixture(t)
  write(join(f.botsDir, 'developer'), 'skills/legacy-factory/SKILL.md', 'EDITED-SKILL-MARKER\n')
  f.markers.push('EDITED-SKILL-MARKER')
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, false)
  assert.deepEqual(report.bots[2], { name: 'Legacy Developer', status: 'drift', identity: true, skill: false })
  assertReadOnly(f, before, r)
})

test('hash key missing from the install record is drift', t => {
  const f = fixture(t)
  const path = join(f.project, '.factory/installs/orca.json')
  const record = JSON.parse(readFileSync(path, 'utf8'))
  delete record.hashes['bot/Legacy Reviewer/SKILL.md']
  writeFileSync(path, JSON.stringify(record))
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, false)
  assert.deepEqual(report.bots[3], { name: 'Legacy Reviewer', status: 'drift', identity: true, skill: false })
  assertReadOnly(f, before, r)
})

test('missing identity file is drift', t => {
  const f = fixture(t)
  rmSync(join(f.botsDir, 'po/SOUL.md'))
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.deepEqual(report.bots[0], { name: 'Legacy PO', status: 'drift', identity: false, skill: true })
  assertReadOnly(f, before, r)
})

test('missing install record exits non-zero without leaking content', t => {
  const f = fixture(t)
  rmSync(join(f.project, '.factory/installs/orca.json'))
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /错误/)
  assert.equal(r.stdout.trim(), '')
  assertReadOnly(f, before, r)
})

test('invalid install record exits non-zero', t => {
  const f = fixture(t)
  write(f.project, '.factory/installs/orca.json', JSON.stringify({ version: 1, target: 'codex', teamName: 'legacy', hashes: {} }))
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /安装记录/)
  assertReadOnly(f, before, r)
})

test('corrupt install record JSON exits 1 with a Chinese error and no leak', t => {
  const f = fixture(t)
  write(f.project, '.factory/installs/orca.json', '{"broken": BROKEN-MANIFEST-MARKER}')
  f.markers.push('BROKEN-MANIFEST-MARKER')
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /错误：安装记录不是合法 JSON /)
  assert.equal(r.stdout.trim(), '')
  assertReadOnly(f, before, r)
})

test('corrupt bot.json exits 1 with a Chinese error and no leak', t => {
  const f = fixture(t)
  write(join(f.botsDir, 'po'), 'bot.json', '{"name": BROKEN-BOT-MARKER}')
  f.markers.push('BROKEN-BOT-MARKER')
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /错误：机器人描述不是合法 JSON /)
  assert.equal(r.stdout.trim(), '')
  assertReadOnly(f, before, r)
})

test('null bot.json is ignored without an English TypeError', t => {
  const f = fixture(t)
  write(join(f.botsDir, 'custom'), 'bot.json', 'null\n')
  rmSync(join(f.botsDir, 'po/bot.json'))
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1)
  const report = JSON.parse(r.stdout)
  assert.deepEqual(report.bots[0], { name: 'Legacy PO', status: 'missing', identity: false, skill: false })
  for (const bot of report.bots.slice(1)) assert.equal(bot.status, 'ok')
  assert.doesNotMatch(r.stderr, /TypeError/)
  assertReadOnly(f, before, r)
})

test('missing or linked bots directory exits non-zero', t => {
  const f = fixture(t)
  symlinkSync(join(f.dir), join(f.home, '.linked'))
  rmSync(f.botsDir, { recursive: true })
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  let r = run(f, 'bots')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /目录/)
  assertReadOnly(f, before, r)
  const real = join(f.home, 'real-bots')
  write(real, 'po/bot.json', JSON.stringify({ name: 'Legacy PO' }))
  symlinkSync(real, f.botsDir)
  const r2 = run(f, 'bots')
  assert.equal(r2.status, 1)
  assert.match(r2.stderr, /符号链接/)
  assertNoLeak(f, r2)
})

test('symlinked bot file is rejected', t => {
  const f = fixture(t)
  const outside = join(f.dir, 'outside-soul.txt')
  writeFileSync(outside, 'OUTSIDE-MARKER\n')
  f.markers.push('OUTSIDE-MARKER')
  rmSync(join(f.botsDir, 'po/SOUL.md'))
  symlinkSync(outside, join(f.botsDir, 'po/SOUL.md'))
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  const r = run(f, 'bots')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /符号链接|异常文件/)
  assertReadOnly(f, before, r)
})

test('extra arguments are a usage error (exit 2)', t => {
  const f = fixture(t)
  const before = { home: snapshot(f.home), project: snapshot(f.project) }
  for (const args of [['bots', 'extra'], ['bots', '--bogus']]) {
    const r = run(f, ...args)
    assert.equal(r.status, 2, r.stderr)
    assert.match(r.stderr, /错误/)
    assertReadOnly(f, before, r)
  }
  const h = run(f, 'bots', '-h')
  assert.equal(h.status, 0, h.stderr)
  assert.match(h.stdout, /factory bots/)
  assertNoLeak(f, h)
})

test('other bot names are ignored and absent botsDir is reported', t => {
  const f = fixture(t)
  write(join(f.botsDir, 'custom'), 'bot.json', JSON.stringify({ name: 'Other Bot' }))
  let r = run(f, 'bots')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).bots.length, 4)
  rmSync(f.botsDir, { recursive: true })
  r = run(f, 'bots')
  assert.equal(r.status, 1)
  assert.ok(!existsSync(f.botsDir))
})

test('empty and truncated legacy records never yield an empty or partial success', t => {
  const f = fixture(t)
  const file = join(f.project, '.factory/installs/orca.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  for (const suffix of ['SOUL.md', 'SKILL.md']) delete record.hashes['bot/' + NAMES[2] + '/' + suffix]
  for (const partial of [record, { ...record, hashes: {} }, { ...record, orcaBots: { build: NAMES[2] } }]) {
    writeFileSync(file, JSON.stringify(partial))
    const before = { home: snapshot(f.home), project: snapshot(f.project) }
    const result = run(f, 'bots')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /安装记录/)
    assertReadOnly(f, before, result)
  }
})

function blankProject(t) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-blank-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const project = join(dir, 'project')
  const source = join(dir, 'factory')
  for (const base of [home, project, source]) mkdirSync(base)
  for (const part of ['src', 'teams', 'bin', 'skills', 'package.json']) {
    cpSync(fileURLToPath(new URL('../' + part, import.meta.url)), join(source, part), { recursive: true })
  }
  const runLocal = (...args) => spawnSync(process.execPath, [join(source, 'bin/factory.mjs'), ...args],
    { cwd: project, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } })
  return { project, home, source, runLocal }
}

test('fresh project-only install verifies all seven roles without reading or creating a bot home', t => {
  const { project, home, runLocal } = blankProject(t)
  const install = runLocal('install', 'orca')
  assert.equal(install.status, 0, install.stderr)
  assert.deepEqual(readdirSync(home), [])
  assert.equal(JSON.parse(install.stdout).command, 'factory')
  for (const folder of ['bin','src']) assert.ok(!existsSync(join(project, '.factory/tools/orca', folder)))
  // An invalid native bot description must not interfere with a project-only check.
  write(home, '.orca/bots/invalid/bot.json', '{BROKEN-NATIVE-MARKER}')
  const before = { home: snapshot(home), project: snapshot(project) }
  const result = runLocal('bots')
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.scope, 'project')
  assert.deepEqual(report.bots.map(b => b.role), ['coordinator', 'spec', 'tech', 'build', 'review', 'repair', 'approve'])
  assert.deepEqual(report.bots.map(b => b.name), [
    'Factory Coordinator', 'Factory Planner', 'Factory Tech Planner', 'Factory Builder', 'Factory Inspector', 'Factory Fixer', 'Factory Approver'
  ])
  assert.ok(report.bots.every(b => b.status === 'ok' && b.identity && b.skill))
  assertReadOnly({ home, project, markers: ['BROKEN-NATIVE-MARKER'] }, before, result)
  const manifest = join(project, '.factory/installs/orca.json')
  const record = JSON.parse(readFileSync(manifest, 'utf8'))
  const base = '.factory/tools/orca/bots/'
  write(project, base + 'spec/SOUL.md', 'MODIFIED-SOUL-MARKER')
  rmSync(join(project, base + 'build/SKILL.md'))
  delete record.hashes[base + 'approve/SOUL.md']
  writeFileSync(manifest, JSON.stringify(record))
  const drift = runLocal('bots')
  assert.equal(drift.status, 1)
  const changed = JSON.parse(drift.stdout)
  assert.equal(changed.ok, false)
  assert.deepEqual(changed.bots.filter(b => b.status === 'drift').map(b => b.role), ['spec','build','approve'])
  assertNoLeak({ markers: ['BROKEN-NATIVE-MARKER', 'MODIFIED-SOUL-MARKER'] }, drift)
  delete record.projectBots.approve
  writeFileSync(manifest, JSON.stringify(record))
  const missing = runLocal('bots')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /安装记录/)
})

test('skills-only bindings ignore unowned identities but never downgrade taken-over bots', t => {
  const { project, home, runLocal } = blankProject(t)
  const names = ['Coordinator', 'Planner', 'Tech Planner', 'Builder', 'Inspector', 'Fixer', 'Approver']
  const bots = join(home, '.orca/bots')
  for (const name of names) write(bots, name + '/bot.json', JSON.stringify({ name: 'Factory ' + name }))
  const install = flag => {
    const result = runLocal('install', 'orca', flag)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const check = status => {
    const result = runLocal('bots')
    assert.equal(result.status, status, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.scope, 'native')
    assert.equal(report.ok, status === 0)
    return report.bots
  }
  install('--bots')
  write(bots, 'Builder/SOUL.md', 'private user identity')
  assert.deepEqual(install('--bots').changed, [])
  const report = check(0)
  assert.equal(report.length, names.length)
  assert.ok(report.every(b => b.identity === null && b.skill && b.status === 'ok'))
  const skill = join(bots, 'Builder/skills/standard-factory/SKILL.md')
  const original = readFileSync(skill)
  writeFileSync(skill, 'edited')
  assert.deepEqual(check(1).find(bot => bot.name === 'Factory Builder'), {name: 'Factory Builder', identity: null, skill: false, status: 'drift'})
  writeFileSync(skill, original)
  install('--takeover')
  assert.ok(check(0).every(b => b.identity === true))
  rmSync(join(bots, 'Builder/SOUL.md'))
  install('--bots')
  assert.deepEqual(check(1).find(bot => bot.name === 'Factory Builder'), {name: 'Factory Builder', identity: false, skill: true, status: 'drift'})
  const manifest = join(project, '.factory/installs/orca.json')
  const record = JSON.parse(readFileSync(manifest))
  delete record.hashes['bot/Factory Coordinator/SOUL.md']
  writeFileSync(manifest, JSON.stringify(record))
  install('--bots')
  assert.equal(check(1)[0].identity, false)
})

test('upgrading a team safely retires its removed native role files on all platforms', t => {
  const { project, source, runLocal } = blankProject(t)
  const team = JSON.parse(readFileSync(join(source, 'teams/standard.json')))
  const select = roles => write(source, 'teams/custom.json', JSON.stringify({ ...team, roles }))
  const specs = {
    codex: ['.codex/agents/writer.toml', '.factory/tools/codex/.codex/agents/writer.toml',
      '.factory/tools/codex/skills/custom-writer/SKILL.md'],
    dsh: ['.factory/tools/dsh/skills/custom-dsh-writer/SKILL.md'],
    orca: ['.factory/tools/orca/bots/writer/SOUL.md', '.factory/tools/orca/bots/writer/SKILL.md'],
  }
  const args = target => ['install', target, '--team', 'custom', ...(target === 'dsh' ? ['--project-only'] : [])]
  select({ ...team.roles, writer: 'Write release notes.' })
  for (const target of Object.keys(specs)) {
    const install = runLocal(...args(target))
    assert.equal(install.status, 0, install.stderr)
  }
  select(team.roles)
  for (const [target, paths] of Object.entries(specs)) {
    for (const file of paths) assert.ok(existsSync(join(project, file)), file)
    const custom = join(project, dirname(paths.at(-1)), 'mine.md')
    writeFileSync(custom, 'my own notes')
    const edited = join(project, paths[0])
    const original = readFileSync(edited)
    writeFileSync(edited, 'local edits')
    const before = snapshot(project)
    assert.match(runLocal(...args(target)).stderr, /拒绝覆盖/)
    assert.deepEqual(snapshot(project), before)
    writeFileSync(edited, original)
    const preview = JSON.parse(runLocal(...args(target), '--dry-run').stdout)
    for (const file of paths) {
      assert.ok(preview.changed.includes(file), file)
      assert.ok(existsSync(join(project, file)))
    }
    const upgrade = runLocal(...args(target))
    assert.equal(upgrade.status, 0, upgrade.stderr)
    assert.deepEqual(JSON.parse(upgrade.stdout).changed, preview.changed)
    assert.equal(readFileSync(custom, 'utf8'), 'my own notes')
    const record = JSON.parse(readFileSync(join(project, '.factory/installs', target + '.json')))
    for (const file of paths) {
      assert.ok(!existsSync(join(project, file)), file)
      assert.ok(!Object.hasOwn(record.hashes, file))
    }
    assert.deepEqual(JSON.parse(runLocal(...args(target)).stdout).changed, [])
  }
})
