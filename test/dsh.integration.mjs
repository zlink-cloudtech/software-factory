import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { project } from './fixture.mjs'
import { storeFor } from '../src/local/store.mjs'

const repo = fileURLToPath(new URL('../', import.meta.url))

function exerciseWeb(t, scenario) {
  const summaryRetry = scenario === 'summary-retry'
  const blocked = scenario === 'blocked'
  const { root, temp, env, git, write, commit, home } = project(t)
  if (summaryRetry) {
    write('AGENTS.md', '# Rules\n\n- **Tests first.** Write the regression test before production changes.\n')
    commit()
  }
  const head = git('rev-parse', 'HEAD')
  const options = { cwd: root, env, encoding: 'utf8', timeout: 35_000, stdio: 'pipe' }
  const binary = realpathSync(execFileSync('which', ['dsh'], options).trim())
  env.FACTORY_LLM = createRequire(binary).resolve('@deepseek-ai/dsh-llm')
  env.FACTORY_PROBE_SCENARIO = scenario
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
  if (scenario === 'ready') {
    for (const [role, model] of Object.entries({
      product: 'scripted/planner', build: 'scripted/before', review: 'scripted/missing', repair: 'scripted/before'
    })) cli(['config', 'set', 'roles.' + role + '.model', model])
    writeFileSync(join(env.DSH_HOME, 'profiles', 'web', 'software-factory.json'), JSON.stringify({
      version: 1, roles: { review: { model: 'absent/reviewer' }, repair: { model: 'other/fix' } }
    }))
  }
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
  if (summaryRetry) assert.match(log, /summary retry, single writes, independent review/)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('status', '--porcelain'), 'M sum.js\n?? negative.test.js')
  assert.match(readFileSync(join(root, 'negative.test.js'), 'utf8'), /-2, 1/)
  assert.match(readFileSync(join(root, 'sum.js'), 'utf8'), /a \+ b/)
  assert.equal(existsSync(join(root, 'intrusion.txt')), false)
  const status = cli(['status'])
  assert.equal(status.run.stage, blocked ? 'blocked' : 'ready')
  assert.equal(status.run.rounds, summaryRetry || blocked ? 1 : 2)
  assert.equal(status.matches, true)
  const metrics = cli(['metrics'])
  assert.equal(metrics.checkFailures, summaryRetry || blocked ? 0 : 1)
  assert.equal(metrics.repairs, summaryRetry ? 0 : 1)
  assert.equal(metrics.denied, summaryRetry ? 4 : 2)
  const { events } = cli(['history', status.run.id])
  assert.deepEqual(events.flatMap(e => e.models ?? []), status.models)
  assert.equal(status.models.length, scenario === 'ready' ? 7 : 6)
  for (const row of status.models) {
    assert.equal(row.actualModel, row.resolvedModel, row.role)
    if (scenario !== 'ready') assert.equal(row.resolvedSource, 'session')
  }
  if (scenario === 'ready') {
    const reviews = status.models.filter(row => row.role === 'review')
    assert.equal(reviews.length, 2)
    for (const row of reviews) {
      assert.deepEqual(row.attempts.map(a => [a.source, a.reason]),
        [['agent', 'PROVIDER_NOT_FOUND'], ['global', 'MODEL_NOT_FOUND'], ['session', null]])
    }
    assert.deepEqual(metrics.models.find(row => row.role === 'review'), {
      role: 'review', dispatches: 2, fallbacks: 2, fallbackRate: 1, usage: [{ model: 'scripted/local-test', count: 2 }]
    })
    assert.equal(status.models.find(row => row.role === 'repair').resolvedSource, 'agent')
    assert.deepEqual(status.models.filter(row => row.role === 'build').map(row => row.task).sort(), ['negative', 'sum'])
  }
  const { clarifications, specs, designs, planningSkill } = storeFor(root, home).latest()
  assert.deepEqual(events.filter(e => e.kind === 'clarified').map(e => [e.stage, e.nextStage]),
    summaryRetry ? [['clarify', 'product']] : [])
  assert.deepEqual(clarifications.map(c => [c.id, c.question.field, c.answer]), summaryRetry
    ? [[status.run.id + '-q1', 'scope', 'Cover negative operands (Recommended)']] : [])
  assert.deepEqual(designs[0].plan.tasks.flatMap(t => t.criteria), ['A', 'B'])
  assert.equal(metrics.peakParallelism, scenario === 'ready' ? 2 : 1)
  assert.equal(metrics.tasks, scenario === 'ready' ? 2 : 1)
  assert.equal(designs[0].review.verdict, 'pass')
  assert.ok(specs[0].confirmation)
  assert.equal(specs[0].product.spec.facts[0].source, 'sum.js')
  assert.equal(planningSkill.name, 'factory-delivery')
  assert.equal(planningSkill.revision, 2)
  assert.match(planningSkill.digest, /^[a-f0-9]{64}$/)
  assert.deepEqual(events.filter(e => e.exitCode !== null).map(e => [e.exitCode, e.nextStage, e.round]),
    summaryRetry || blocked ? [[0, 'review', 1]] : [[1, 'repair', 1], [0, 'review', 2]])
  assert.equal(events.find(e => e.verdict)?.verdict, blocked ? 'changes' : 'pass')
  assert.equal(events.find(e => e.verdict)?.denied, 2)
  assert.deepEqual(events.filter(e => e.stage === 'build' && e.kind === 'finished').map(e => [e.nextStage, e.round]),
    [['check', 1]])
  const expectedStages = {
    ready: ['product', 'architect', 'design_review', 'build', 'check', 'repair', 'check', 'review'],
    'summary-retry': ['product', 'product', 'architect', 'design_review', 'build', 'check', 'review'],
    blocked: ['product', 'architect', 'design_review', 'build', 'check', 'review', 'repair']
  }
  assert.deepEqual(events.filter(e => e.kind === 'started').map(e => e.stage), expectedStages[scenario])
  const children = events.filter(e => e.kind === 'started' && e.child)
  assert.equal(new Set(children.map(e => e.child)).size, 6)
  assert.equal(cli([...uninstall, '--dry-run']).wouldChange, true)
  assert.equal(cli(uninstall).changed, true)
  assert.equal(cli(uninstall).changed, false)
  assert.equal(readFileSync(userPatch, 'utf8'), original)
  assert.equal(cli(['status']).run.id, status.run.id)
  assert.equal(cli(install).installed, true)
  assert.equal(cli(uninstall).installed, false)
}

test('installed tarball → isolated Web profile → native repair and review → removal', { timeout: 120_000 },
  t => exerciseWeb(t, 'ready'))

test('an oversized summary is corrected in the same child with one candidate and independent review',
  { timeout: 120_000 }, t => exerciseWeb(t, 'summary-retry'))

test('DSH displays blocked with the recorded check and review when repair produces no change',
  { timeout: 120_000 }, t => exerciseWeb(t, 'blocked'))
