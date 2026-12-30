import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, renameSync } from 'node:fs'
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
  await x.step()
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

test('a quiescent copy of both databases is usable at the original worktree path', async t => {
  const x = scenario(t)
  await x.start()
  await x.step()
  const status = () => JSON.parse(run(x, 'status', '--json').stdout)
  const state = status()
  const path = join(x.home, '.software-factory', 'v1', state.workspaceKey)
  const backup = join(x.temp, 'private-backup')
  cpSync(path, backup, { recursive: true, preserveTimestamps: true })
  renameSync(path, join(x.temp, 'prior-records'))
  cpSync(backup, path, { recursive: true, preserveTimestamps: true })
  assert.deepEqual(status(), state)
  await assert.rejects(x.start(), { code: 'ACTIVE' })
  assert.equal((await x.step()).run.stage, 'check')
  assert.equal(x.store.history().at(-1).revision, state.run.revision + 2)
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
  assert.match(run(x, 'help').stdout, /factory install dsh/)
  assert.match(run(x, '--version').stdout, /^\d+\.\d+\.\d+/)
  assert.equal(run(x, 'context', '--json').status, 0)
})

test('each new run gets its own event history and counters include prior outcomes', async t => {
  const x = scenario(t, { confirm: async () => 'allowed-once' })
  const first = await x.start()
  await x.call('factory_close', x.target(), x.signal)
  await x.start()
  assert.equal(x.store.metrics().active, 1)
  assert.equal(x.store.metrics().closed, 1)
  for (const stage of ['build', 'check', 'review', 'ready']) assert.equal((await x.step()).run.stage, stage)
  const { runs, ready, blocked, active, pending, closed } = x.store.metrics()
  assert.equal(runs, 2)
  assert.equal(ready + closed + blocked + active, runs)
  assert.equal(pending, 0)
  const { events } = JSON.parse(run(x, 'history', first.run.id, '--json').stdout)
  assert.deepEqual(events.map(e => e.nextStage), ['plan', 'closed'])
  assert.equal(x.store.history().length, 11)
})
