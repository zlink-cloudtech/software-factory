import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const names = ['Factory Coordinator', 'Factory Planner', 'Factory Tech Planner', 'Factory Builder', 'Factory Inspector', 'Factory Fixer', 'Factory Approver', 'Other Bot']
const inspector = names.indexOf('Factory Inspector')
const read = file => readFileSync(file, 'utf8')
function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'factory-identity-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cwd = join(home, 'project')
  const source = join(home, 'source')
  mkdirSync(cwd)
  mkdirSync(source)
  for (const name of ['src','bin','teams','skills','package.json']) {
    cpSync(fileURLToPath(new URL('../' + name, import.meta.url)), join(source, name), {recursive:true})
  }
  const bots = names.map((name, index) => {
    const base = join(home, '.orca/bots', String(index))
    mkdirSync(base, {recursive:true})
    writeFileSync(join(base, 'bot.json'), JSON.stringify({ name }))
    writeFileSync(join(base, 'SOUL.md'), 'original ' + name)
    return base
  })
  function run(...args) {
    return spawnSync(process.execPath, [join(source, 'bin/factory.mjs'), 'install', ...args],
      { cwd, encoding:'utf8', env:{ ...process.env, HOME:home } })
  }
  function install(...args) {
    const result = run('orca', ...args)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { cwd, source, bots, run, install }
}

test('explicit takeover previews and backs up only the seven standard identities', t => {
  const { cwd, source, bots, install, run } = fixture(t)
  assert.equal(run('codex', '--takeover').status, 2)
  assert.notEqual(run('orca', '--takeover', '--team', 'absent').status, 0)
  const preview = install('--takeover', '--dry-run')
  assert.deepEqual(readdirSync(cwd), [])
  assert.ok(!existsSync(join(source, 'dist')))
  assert.equal(preview.backups.length, names.length - 1)
  assert.ok(preview.backups.every(path => !existsSync(path)))
  const result = install('--takeover')
  assert.deepEqual(result.changed, preview.changed)
  assert.deepEqual(result.backups, preview.backups)
  assert.equal(result.botJsonChanged, false)
  for (const [i, base] of bots.entries()) {
    const name = names[i]
    assert.equal(read(join(base, 'bot.json')), JSON.stringify({ name }))
    const soul = read(join(base, 'SOUL.md'))
    if (name === 'Other Bot') {
      assert.equal(soul, 'original ' + name)
      assert.deepEqual(readdirSync(base).sort(), ['SOUL.md','bot.json'])
      continue
    }
    assert.ok(soul.startsWith('你是软件工厂的 ' + name))
    assert.ok(soul.includes(cwd))
    assert.match(soul, /skills\/standard-factory\/SKILL.md/)
    assert.ok(existsSync(join(base, 'skills/standard-factory/SKILL.md')))
    assert.equal(read(result.backups[i]), 'original ' + name)
    assert.equal(statSync(result.backups[i]).mode & 0o777, 0o600)
  }
  assert.deepEqual(install('--takeover').changed, [])
  assert.deepEqual(install('--takeover', '--dry-run').backups, [])
  writeFileSync(join(bots[inspector], 'SOUL.md'), 'local')
  assert.match(run('orca', '--takeover').stderr, /拒绝覆盖/)
  assert.equal(read(join(bots[inspector], 'SOUL.md')), 'local')
})

test('skills-only installation keeps identities and takeover preflights symlinks and backup conflicts', t => {
  const { bots, install, run } = fixture(t)
  install('--bots')
  const last = join(bots[inspector], 'SOUL.md')
  assert.equal(read(last), 'original Factory Inspector')
  const backup = install('--takeover', '--dry-run').backups[inspector]
  writeFileSync(backup, 'local backup')
  assert.match(run('orca', '--takeover').stderr, /拒绝覆盖已有备份/)
  assert.equal(read(backup), 'local backup')
  rmSync(backup)
  rmSync(last)
  symlinkSync(join(bots.at(-1), 'SOUL.md'), last)
  assert.match(run('orca', '--takeover').stderr, /符号链接/)
  assert.equal(read(last), 'original Other Bot')
  assert.equal(read(join(bots[0], 'SOUL.md')), 'original Factory Coordinator')
  assert.ok(!readdirSync(bots[0]).some(name=>name.endsWith('.bak')))
})

test('init --runner orca selects Orca without taking over any bots', t => {
  const { cwd, source, bots } = fixture(t)
  const result = spawnSync(process.execPath, [join(source, 'bin/factory.mjs'), 'init', '--runner', 'orca'],
    { cwd, encoding:'utf8', env:{ ...process.env, HOME:join(cwd, '..') } })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(read(join(cwd, '.factory/config.json'))).runner, 'orca')
  assert.equal(read(join(bots[0], 'SOUL.md')), 'original Factory Coordinator')
})

test('owner Home schedules once while native group turns precede manual instructions', t => {
  const { bots, cwd, install } = fixture(t)
  install('--takeover')
  for (const base of bots.slice(0, -1)) {
    const soul = read(join(base, 'SOUL.md'))
    const skill = read(join(base, 'skills/standard-factory/SKILL.md'))
    for (const guide of [soul, skill]) {
      const native = guide.slice(0, guide.indexOf(cwd))
      assert.match(native, /机主 Home 只安排本机器人/)
      assert.match(native, /指定岗位、权限和工作树/)
      assert.match(native, /禁止转派、切回项目根目录或另启流水线/)
      assert.match(native, /禁止修改 SOUL、配置或记忆/)
      assert.ok(guide.includes(cwd))
      assert.match(guide, /--runs-in chat:<memberSessionId> --once/)
      assert.match(guide, /原生群内直接给出一次最终回复，不 @/)
      assert.match(guide, /指定临时任务文件/)
      assert.match(guide, /禁止执行 factory approve 或 factory reject/)
      assert.doesNotMatch(guide, /PASS 或 FAIL|MERGE 或 HOLD|末行裁定/)
      assert.doesNotMatch(guide, /FACTORY_RESULT_|orca orchestration reply|--chat new|全新独立会话|ORCA_TERMINAL_HANDLE/)
    }
    assert.match(soul, /仅手动使用时从本机器人目录读取/)
    assert.match(skill, /以下仅供手动使用[\s\S]*从该项目根目录执行/)
    assert.match(skill, /&& factory status/)
    assert.doesNotMatch(skill, /bin\/factory\.mjs/)
  }
  const coordinator = read(join(bots[0], 'skills/standard-factory/SKILL.md'))
  assert.match(coordinator, /init --runner codex/)
  assert.match(coordinator, /regular terminal[\s\S]*factory group --dry-run[\s\S]*init --runner orca/)
  assert.doesNotMatch(coordinator, /Hand each stage/)
})

test('CLI accepts a custom team and combines its configured bot roles', t => {
  const { source, bots, install } = fixture(t)
  const team = JSON.parse(read(join(source, 'teams/standard.json')))
  team.name = 'billing'
  team.bots = { repair: 'Factory Builder', approve: names[0] }
  writeFileSync(join(source, 'teams/billing.json'), JSON.stringify(team))
  const args = ['--team','billing','--takeover']
  const preview = install(...args, '--dry-run')
  assert.equal(preview.backups.length, 5)
  assert.deepEqual(install(...args).changed, preview.changed)
  const skill = read(join(bots[names.indexOf('Factory Builder')], 'skills/billing-factory/SKILL.md'))
  assert.match(skill, /billing · build/)
  assert.match(skill, /billing · repair/)
  assert.equal(read(join(bots[names.indexOf('Factory Fixer')], 'SOUL.md')), 'original Factory Fixer')
  assert.deepEqual(install(...args).changed, [])
})
