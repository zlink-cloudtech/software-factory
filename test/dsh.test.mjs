import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROLES } from '../src/contract.mjs'
import { build } from '../src/build.mjs'
import { dshPackageName, dshPatch, installDsh } from '../src/adapters/dsh.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(file, 'utf8')
function isolate(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'factory dsh ')))
  const env = {
    HOME: home, DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
    XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.data'), XDG_STATE_HOME: join(home, '.state'),
    PATH: process.env.PATH
  }
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name]
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old })
    process.env[name] = value
  }
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return { home, directory: build(source, join(home, 'plugin packages')).dsh.dir }
}

test('DSH patch adds a host skill provider without touching default profiles or models', t => {
  const { directory, home } = isolate(t)
  process.env.PATH = home
  const result = installDsh({ directory, dryRun: true })
  assert.equal(result.profile, 'web')
  assert.equal(dshPackageName(), 'software-factory-standard-dsh')
  assert.equal(dshPackageName({ id:'another' }), 'software-factory-another-dsh')
  assert.throws(() => dshPackageName('../other'), /Invalid DSH team/)
  assert.equal(result.packageName, 'software-factory-standard-dsh')
  assert.equal(existsSync(process.env.DSH_HOME), false)
  assert.ok(!JSON.stringify(result).includes(home))
  const patch = read(join(directory, 'cordis.patch.yml'))
  assert.equal(patch, dshPatch())
  assert.match(patch, /^- insert:/)
  assert.match(patch, /customSkillDirs:/)
  assert.match(patch, /includeDefaultRoots: false/)
  assert.ok(patch.includes(result.packageName + '/package.json'))
  assert.ok(dshPatch('another').includes('software-factory-another-dsh/package.json'))
  assert.doesNotMatch(patch, /agent-default-model|disabled: true/)
  assert.throws(() => dshPatch("x'\n"), /Invalid DSH team/)
  assert.throws(() => installDsh({ directory, profile: '../web' }), /profile/)
  assert.throws(() => installDsh({ directory: '.' }), /插件包/)
})

test('DSH installer passes one absolute link argument and suppresses private diagnostics', t => {
  const { home, directory } = isolate(t)
  process.env.PATH = home
  const command = join(home, 'dsh')
  writeFileSync(command, '#!' + process.execPath + '\n' + String.raw`
    const fs = require('node:fs')
    const path = require('node:path')
    const args = process.argv.slice(2)
    fs.writeFileSync(path.join(__dirname,'args'),JSON.stringify({args,cwd:process.cwd()}))
    const name = 'software-factory-standard-dsh'
    const target = path.join(process.env.DSH_HOME,'profiles',args[2])
    const link = path.join(target,'node_modules',name)
    fs.mkdirSync(path.dirname(link), {recursive:true})
    fs.symlinkSync(args[4].slice('link:'.length), link)
    fs.writeFileSync(path.join(target,'package.json'),JSON.stringify({dsh:{profile:{bundles:[name]}}}))
  `, {mode:0o755})
  const result = installDsh({ directory, profile:'headless' })
  assert.equal(result.registered, true)
  const {args, cwd} = JSON.parse(read(join(home, 'args')))
  assert.deepEqual(args, ['plugin','--profile','headless','add','link:' + directory])
  assert.notEqual(cwd, directory)
  assert.notEqual(cwd, process.cwd())
  assert.equal(existsSync(join(directory, 'pnpm-lock.yaml')), false)
  writeFileSync(command, '#!' + process.execPath + '\nconsole.error("SECRET"); process.exit(1)')
  assert.throws(() => installDsh({ directory }), err => !err.message.includes(home) && !err.message.includes('SECRET'))
  writeFileSync(command, '#!' + process.execPath + '\n')
  assert.throws(() => installDsh({ directory }), /无法确认/)
})

// Opt in only on a machine with the DSH CLI. Tests never use the real profile.
test('real DSH profiles discover all packaged roles, including live web skill registry',
  { skip: process.env.FACTORY_TEST_DSH !== '1', timeout:30000 }, t => {
    const { home, directory } = isolate(t)
    const opts = { cwd: home, timeout:15000, encoding:'utf8', stdio:['ignore','pipe','ignore'] }
    for (const profile of ['web','headless']) {
      if (profile === 'headless') {
        // Installing the web UI's skills must not mutate the runner profile.
        const before = execFileSync('dsh', ['headless', '--dump-config'], opts)
        assert.doesNotMatch(before, /software-factory-standard-skills/)
      }
      const first = installDsh(profile === 'web' ? { directory } : { directory, profile })
      assert.equal(first.packageName, dshPackageName('standard'))
      assert.deepEqual(installDsh({ directory, profile }), first)
      const config = JSON.parse(read(join(home,'.dsh/profiles',profile,'package.json')))
      assert.equal(config.dsh.profile.bundles.filter(x => x === first.packageName).length, 1)
      const dump = execFileSync('dsh', [profile,'--dump-config'], opts)
      assert.match(dump, /software-factory-standard-skills[\s\S]+customSkillDirs:[\s\S]+software-factory-standard-dsh\/package.json/)
    }
    // Read the host registry through a temporary diagnostic plugin. No model calls.
    const probe = join(home,'probe.cjs')
    writeFileSync(probe, String.raw`
      module.exports = { name:'factory-skill-check', inject:['skills'], apply(ctx) {
        setTimeout(async () => {
          const rows = await ctx.skills.list({ cwd:process.cwd(), signal:AbortSignal.timeout(3000) })
          const names = rows.map(row=>row.name).filter(name=>name.startsWith('standard-dsh-') || name.startsWith('factory-')).sort()
          require('node:fs').writeFileSync('roles.json',JSON.stringify(names))
          process.exit(0)
        }, 1200)
      }}
    `)
    writeFileSync(join(home,'probe.yml'), '- insert:\n    - id: factory-check\n      name: ' + JSON.stringify(probe) + '\n')
    const result = spawnSync('dsh', ['web','--patch','./probe.yml','--no-open','--host','127.0.0.1','--port','0'],
      { ...opts, stdio:'ignore', killSignal:'SIGKILL' })
    assert.equal(result.status, 0)
    assert.deepEqual(JSON.parse(read(join(home,'roles.json'))),
      ['factory-docs','factory-mcp-builder','factory-readme-creator','factory-skill-creator','factory-spec',
        ...['coordinator', ...ROLES].sort().map(role => 'standard-dsh-' + role)])
  })
