import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { digest } from '../src/identity.mjs'
import { checked, scenario } from './fixture.mjs'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
function run(x, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: x.root, env: x.env, encoding: 'utf8', timeout: 10_000
  })
  assert.ok(!result.error)
  return result
}

test('both CLI formats omit request text, file names, child prompts and raw failures', async t => {
  const x = scenario(t)
  const marker = 'fixture-private-marker'
  await x.start(marker)
  await x.toBuild()
  await x.step()
  x.host.check = async () => ({ ...checked(1), stdout: marker, stderr: marker })
  await x.step()
  x.host.delegate = async () => { throw new Error(marker) }
  const result = await x.step()
  assert.equal(result.run.reason, 'HOST_FAILURE')
  const target = x.target()
  const before = x.store.history()
  for (const args of [['status'], ['history'], ['history', target.id], ['metrics']]) {
    for (const suffix of [[], ['--json']]) {
      const output = run(x, ...args, ...suffix)
      assert.equal(output.status, 0)
      assert.doesNotMatch(output.stdout + output.stderr, /fixture-private-marker|sum\.js|Fix addition|caller|module\.exports/)
      if (suffix.length) assert.ok(JSON.parse(output.stdout).ok)
      else assert.match(output.stdout, /HOST_FAILURE/)
    }
  }
  const { run: current, workspaceKey } = JSON.parse(run(x, 'status', '--json').stdout)
  assert.equal(current.reason, 'HOST_FAILURE')
  assert.equal(workspaceKey, digest(x.root))
  assert.deepEqual(x.store.history(), before)
  assert.deepEqual(x.target(), target)
})

const mode = path => statSync(path).mode & 0o777

function recordFiles(directory) {
  return readdirSync(directory).sort().map(name => {
    const file = join(directory, name)
    assert.equal(mode(file), 0o600, name)
    return [name, digest(readFileSync(file))]
  })
}

function copyRecords(source, destination) {
  mkdirSync(destination, { mode: 0o700 })
  for (const name of readdirSync(source)) {
    cpSync(join(source, name), join(destination, name), { preserveTimestamps: true })
  }
  assert.equal(mode(destination), 0o700)
  assert.deepEqual(recordFiles(destination), recordFiles(source))
}

test('a quiescent copy of both databases is usable at the original worktree path', async t => {
  const x = scenario(t)
  await x.start()
  await x.toBuild()
  const status = () => JSON.parse(run(x, 'status', '--json').stdout)
  const state = status()
  const path = join(x.home, '.software-factory', 'v1', state.workspaceKey)
  const backup = join(x.temp, 'private-backup')
  copyRecords(path, backup)
  renameSync(path, join(x.temp, 'prior-records'))
  copyRecords(backup, path)
  assert.deepEqual(status(), state)
  await assert.rejects(x.start(), { code: 'ACTIVE' })
  assert.equal((await x.step()).run.stage, 'check')
  assert.equal(x.store.history().at(-1).revision, state.run.revision + 2)
})

test('status reports STORAGE without changing records when only the directory is too permissive', async t => {
  const x = scenario(t)
  await x.start()
  const path = join(x.home, '.software-factory', 'v1', digest(x.root))
  assert.equal(run(x, 'status', '--json').status, 0)
  const before = recordFiles(path)
  chmodSync(path, 0o755)
  const result = run(x, 'status', '--json')
  assert.equal(result.status, 1)
  assert.equal(JSON.parse(result.stdout).code, 'STORAGE')
  assert.equal(mode(path), 0o755)
  assert.deepEqual(recordFiles(path), before)
})

test('the maintenance CLI cannot advance sessions, submit outcomes or approve recovery', t => {
  const x = scenario(t)
  for (const words of [
    ['run'], ['start'], ['step'], ['approve'], ['close'], ['resume'], ['install', 'codex'],
    ['install', 'dsh', '--force'], ['history', '../other'], ['metrics', '--details'], ['docs', 'archive']
  ]) {
    const result = run(x, ...words, '--json')
    assert.equal(result.status, 1)
    assert.equal(JSON.parse(result.stdout).code, 'INVALID_INPUT')
  }
  assert.equal(existsSync(join(x.home, '.software-factory')), false)
  assert.equal(existsSync(x.env.DSH_HOME), false)
  assert.match(run(x, '--version').stdout, /^\d+\.\d+\.\d+/)
  assert.equal(run(x, 'context', '--json').status, 0)
})

test('CLI help describes commands and options without executing them', t => {
  const x = scenario(t)
  function help(...args) {
    const result = run(x, ...args)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stderr, '')
    return result.stdout
  }

  const overview = help()
  assert.match(overview, /^Usage: factory \[GLOBAL_OPTIONS\] <COMMAND> \[OPTIONS\]/)
  assert.match(overview, /^GLOBAL_OPTIONS:/m)
  assert.match(overview, /^COMMAND:\n(?:  .*\n)*  help +\S/m)
  assert.equal(help('help'), overview)
  assert.equal(help('-h'), overview)
  assert.equal(help('--help'), overview)

  const install = help('help', 'install')
  assert.match(install, /^Usage: factory install dsh \[OPTIONS\]/)
  assert.match(install, /^  --dry-run +\S/m)
  assert.equal(help('install', 'dsh', '--help'), install)
  assert.equal(help('--help', 'install'), install)
  assert.match(help('help', 'uninstall'), /^Usage: factory uninstall dsh \[OPTIONS\]/)

  const docs = help('help', 'docs', 'check')
  assert.match(docs, /^Usage: factory docs check \[OPTIONS\]/)
  assert.equal(help('help', 'docs'), docs)
  assert.equal(help('docs', 'check', '-h'), docs)
  for (const command of ['doctor', 'status', 'metrics', 'context']) {
    const page = help('help', command)
    assert.ok(page.startsWith(`Usage: factory ${command} [OPTIONS]\n`))
    assert.match(page, /^  --json +\S/m)
    assert.doesNotMatch(page, /--dry-run/)
  }
  assert.match(help('help', 'history'), /^Usage: factory history \[RUN_ID\] \[OPTIONS\]/)
  assert.match(help('help', 'help'), /^Usage: factory help \[COMMAND \[SUBCOMMAND\]\] \[OPTIONS\]/)

  for (const args of [['help', 'missing'], ['help', 'docs', 'archive'], ['install', 'codex', '-h']]) {
    const result = run(x, ...args)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /INVALID_INPUT.*\n.*factory help/)
  }
  assert.equal(existsSync(join(x.home, '.software-factory')), false)
  assert.equal(existsSync(x.env.DSH_HOME), false)
})

test('CLI accepts the global JSON option before the command or after its arguments', t => {
  const x = scenario(t)
  const history = run(x, '--json', 'history', '00000000-0000-0000-0000-000000000000')
  assert.equal(history.status, 0, history.stderr)
  assert.deepEqual(JSON.parse(history.stdout), { ok: true, events: [] })
  assert.equal(history.stdout, run(x, 'history', '00000000-0000-0000-0000-000000000000', '--json').stdout)

  for (const args of [['--json', 'help', 'missing'], ['--json', 'history', '--json']]) {
    const result = run(x, ...args)
    assert.equal(result.status, 1)
    assert.equal(result.stderr, '')
    assert.equal(JSON.parse(result.stdout).code, 'INVALID_INPUT')
  }
})

test('each new run gets its own event history and counters include prior outcomes', async t => {
  const x = scenario(t, { confirm: async () => 'allowed-once' })
  const first = await x.start()
  await x.call('factory_close', x.target(), x.signal)
  await x.start()
  assert.equal(x.store.metrics().active, 1)
  assert.equal(x.store.metrics().closed, 1)
  for (const stage of ['confirm_spec', 'architect', 'design_review', 'build', 'check', 'review', 'ready']) assert.equal((await x.step()).run.stage, stage)
  const { runs, ready, blocked, active, pending, closed } = x.store.metrics()
  assert.equal(runs, 2)
  assert.equal(ready + closed + blocked + active, runs)
  assert.equal(pending, 0)
  const { events } = JSON.parse(run(x, 'history', first.run.id, '--json').stdout)
  assert.deepEqual(events.map(e => e.nextStage), ['product', 'closed'])
  assert.equal(x.store.history().length, 16)
})
