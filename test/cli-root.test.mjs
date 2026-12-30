import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { project, scenario } from './fixture.mjs'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))

function query(cwd, env, args, status = 0) {
  const result = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd, env, encoding: 'utf8' })
  assert.equal(result.status, status, result.stdout + result.stderr)
  const output = JSON.parse(result.stdout)
  assert.equal(output.ok, status === 0)
  return output
}

test('local queries reject subdirectories and non-repositories before reading storage', t => {
  const { root, temp, home, env } = project(t)
  for (const cwd of [join(root, 'nested'), join(temp, 'outside')]) {
    mkdirSync(cwd)
    for (const command of ['status', 'history', 'metrics']) {
      assert.equal(query(cwd, env, [command], 1).code, 'NOT_GIT_ROOT')
    }
  }
  assert.equal(existsSync(join(home, '.software-factory')), false)
})

test('an unborn Git root can query its empty ledger without creating files', t => {
  const { git, temp, env, home } = project(t)
  const cwd = join(temp, 'unborn')
  git('init', '-q', cwd)
  assert.equal(query(cwd, env, ['status']).run, null)
  assert.deepEqual(query(cwd, env, ['history']).events, [])
  assert.equal(query(cwd, env, ['metrics']).runs, 0)
  assert.equal(existsSync(join(home, '.software-factory')), false)
})

test('staged changes leave the run and its events available for diagnosis', async t => {
  const { root, env, start, git, write } = scenario(t)
  const { run } = await start()
  write('sum.js', 'staged change\n')
  git('add', 'sum.js')
  const status = query(root, env, ['status'])
  assert.equal(status.run.id, run.id)
  assert.equal(status.matches, false)
  assert.deepEqual(query(root, env, ['history', run.id]).events.map(e => e.id), [run.id])
  assert.equal(query(root, env, ['metrics']).runs, 1)
})

test('doctor still reports each check when Git and DSH are unavailable', t => {
  const { root, env, home } = project(t)
  const { checks } = query(root, { ...env, PATH: home }, ['doctor'], 1)
  assert.equal(checks.project.code, 'NOT_GIT_ROOT')
  assert.equal(checks.dsh.ok, false)
  assert.equal(checks.storage.ok, true)
})
