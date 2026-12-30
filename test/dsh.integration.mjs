import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { project } from './fixture.mjs'

const repo = fileURLToPath(new URL('../', import.meta.url))

test('installed tarball → isolated Web profile → native repair and review → removal', { timeout: 120_000 }, t => {
  const { root, temp, env, git } = project(t)
  const head = git('rev-parse', 'HEAD')
  const options = { cwd: root, env, encoding: 'utf8', timeout: 35_000, stdio: 'pipe' }
  const binary = realpathSync(execFileSync('which', ['dsh'], options).trim())
  env.FACTORY_LLM = createRequire(binary).resolve('@deepseek-ai/dsh-llm')
  const archive = execFileSync('npm', ['pack', '--offline', '--silent', '--ignore-scripts', '--pack-destination', temp],
    { ...options, cwd: repo }).trim()
  const prefix = join(temp, 'client')
  execFileSync('npm', ['install', '--offline', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund',
    join(temp, archive)], options)
  const factory = join(prefix, 'node_modules', '.bin', 'factory')
  function cli(args, success = true) {
    const result = spawnSync(factory, [...args, '--json'], options)
    assert.equal(result.status, success ? 0 : 1, args[0] + ' ' + result.stdout)
    return JSON.parse(result.stdout)
  }
  const install = ['install', 'dsh'], uninstall = ['uninstall', 'dsh']
  assert.equal(cli([...install, '--dry-run']).wouldChange, true)
  assert.ok(!existsSync(join(env.DSH_HOME, 'profiles')))
  assert.equal(cli(install).changed, true)
  assert.equal(cli(install).changed, false)
  const userPatch = join(env.DSH_HOME, 'profiles', 'web', 'cordis.patch.yml')
  const original = readFileSync(userPatch, 'utf8')
  try {
    const collision = [
      '- insert:', '    - id: unrelated', "      name: '@deepseek-ai/dsh-agent-preset'",
      '      config:', '        id: other', '        name: Factory', ''
    ].join('\n')
    writeFileSync(userPatch, collision)
    assert.equal(cli(install, false).code, 'PROFILE_CONFLICT')
    assert.equal(readFileSync(userPatch, 'utf8'), collision)
  } finally { writeFileSync(userPatch, original) }
  assert.equal(cli(['doctor']).checks.dsh.installed, true)
  assert.equal(cli(['status']).run, null)
  const patch = join(temp, 'test.yml')
  const adapter = fileURLToPath(new URL('host-probe.mjs', import.meta.url))
  writeFileSync(patch, '- insert:\n    - id: factory-test\n      name: ' + JSON.stringify(adapter) + '\n')
  const web = spawnSync(binary, ['web', '--patch', patch, '--no-open', '--host', '127.0.0.1', '--port', '0'],
    { ...options, killSignal: 'SIGKILL' })
  // Never print the temporary web server URL or session details on failure.
  const log = (web.stdout + '\n' + web.stderr).split('\n').filter(line => line.startsWith('FACTORY_PROBE ')).join('\n')
  assert.equal(web.status, 0, log)
  assert.match(log, /FACTORY_PROBE passed/)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('status', '--porcelain'), 'M sum.js\n?? negative.test.js')
  assert.match(readFileSync(join(root, 'negative.test.js'), 'utf8'), /-2, 1/)
  assert.match(readFileSync(join(root, 'sum.js'), 'utf8'), /a \+ b/)
  assert.equal(existsSync(join(root, 'intrusion.txt')), false)
  const status = cli(['status'])
  assert.equal(status.run.stage, 'ready')
  assert.equal(status.matches, true)
  const metrics = cli(['metrics'])
  assert.equal(metrics.checkFailures, 1)
  assert.equal(metrics.repairs, 1)
  assert.equal(metrics.denied, 2)
  const { events } = cli(['history', status.run.id])
  assert.deepEqual(events.filter(e => e.exitCode !== null).map(e => [e.exitCode, e.nextStage, e.round]),
    [[1, 'repair', 1], [0, 'review', 2]])
  assert.equal(events.at(-1).verdict, 'pass')
  assert.equal(events.at(-1).denied, 2)
  assert.deepEqual(events.filter(e => e.kind === 'started').map(e => e.stage),
    ['plan', 'build', 'check', 'repair', 'check', 'review'])
  const children = events.filter(e => e.kind === 'started' && e.child)
  assert.equal(new Set(children.map(e => e.child)).size, 4)
  assert.equal(cli([...uninstall, '--dry-run']).wouldChange, true)
  assert.equal(cli(uninstall).changed, true)
  assert.equal(cli(uninstall).changed, false)
  assert.equal(readFileSync(userPatch, 'utf8'), original)
  assert.equal(cli(['status']).run.id, status.run.id)
  assert.equal(cli(install).installed, true)
  assert.equal(cli(uninstall).installed, false)
})
