import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(file, 'utf8')
const marker = 'legacy-build-description'

// Install a previous CLI into a disposable native profile, then update from this checkout.
function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'factory refresh ')))
  t.after(() => rmSync(home, { recursive:true, force:true }))
  const cwd = join(home, 'project')
  const old = join(home, 'old')
  const env = {
    PATH:process.env.PATH, HOME:home, CODEX_HOME:join(home,'.codex'),
    DSH_HOME:join(home,'.dsh'), DSH_AGENTS_HOME:join(home,'.agents'),
    XDG_CONFIG_HOME:join(home,'.config'), XDG_CACHE_HOME:join(home,'.cache'),
    XDG_DATA_HOME:join(home,'.data'), XDG_STATE_HOME:join(home,'.state')
  }
  mkdirSync(cwd)
  mkdirSync(env.CODEX_HOME)
  mkdirSync(old)
  for (const name of ['src','bin','teams','skills']) cpSync(join(source,name), join(old,name), {recursive:true})
  const pkg = JSON.parse(read(join(source,'package.json')))
  writeFileSync(join(old,'package.json'), JSON.stringify({ ...pkg, version:'0.0.1' }))
  const team = join(old,'teams/standard.json')
  const model = JSON.parse(read(team))
  model.roles.build.description = marker
  writeFileSync(team, JSON.stringify(model))
  const opts = { cwd, env, timeout:30000, encoding:'utf8', stdio:['ignore','pipe','pipe'], killSignal:'SIGKILL' }
  const cli = (dir,...args) => JSON.parse(execFileSync(process.execPath, [join(dir,'bin/factory.mjs'), ...args], opts))
  return { old, cwd, env, opts, cli, version:pkg.version }
}

test('Codex refresh updates project agents and plugin source, explicit activation refreshes the native cache',
  { skip:process.env.FACTORY_TEST_CODEX !== '1' }, t => {
    const { old, cwd, env, cli, version } = fixture(t)
    const skill = 'skills/standard-build/SKILL.md'
    const cache = v => join(env.CODEX_HOME,'plugins/cache/software-factory/factory-standard',v,skill)
    const agent = join(cwd,'.codex/agents/build.toml')
    const plugin = join(cwd,'.factory/tools/codex',skill)
    cli(old,'install','codex','--activate')
    for (const path of [agent, plugin, cache('0.0.1')]) assert.ok(read(path).includes(marker))
    cli(source,'update','agents','codex')
    for (const path of [agent, plugin]) assert.ok(!read(path).includes(marker))
    assert.equal(existsSync(cache(version)),false)
    cli(source,'update','agents','codex','--activate')
    assert.equal(read(cache(version)),read(plugin))
    assert.deepEqual(cli(source,'update','agents','codex').results[0].changed,[])
  })

test('DSH next web startup reads refreshed skills through the original profile link',
  { skip:process.env.FACTORY_TEST_DSH !== '1' }, t => {
    const { old, cwd, env, opts, cli } = fixture(t)
    const profile = join(env.DSH_HOME,'profiles/web')
    cli(old,'install','dsh')
    const registration = read(join(profile,'package.json'))
    const linked = join(profile,'node_modules/software-factory-standard-dsh')
    const skill = join(linked,'skills/standard-dsh-build/SKILL.md')
    assert.ok(read(skill).includes(marker))
    const override = join(env.DSH_HOME, 'cordis.patch.yml')
    const disabled = '- id: preset-software-factory.standard.review\n  disabled: true\n'
    writeFileSync(override, disabled)
    assert.throws(() => cli(source,'update','agents','dsh'), /无法确认 DSH 预设/)
    assert.ok(read(skill).includes(marker))
    assert.equal(read(override), disabled)
    writeFileSync(override, '[]\n')
    cli(source,'update','agents','dsh')
    assert.equal(read(join(profile,'package.json')),registration)
    assert.equal(realpathSync(linked),join(cwd,'.factory/tools/dsh'))
    assert.ok(!read(skill).includes(marker))
    const probe = join(cwd,'probe.cjs')
    writeFileSync(probe, `
      module.exports = { name:'factory-refresh-check', inject:['skills','agents','agentPresets'], apply(ctx) {
        setTimeout(async () => {
          const handle = await ctx.agents.create({sessionId:'refresh',cwd:process.cwd(),
            setup:scope=>ctx.agentPresets.mount(scope,'software-factory.standard').then(()=>undefined)})
          const rows = await ctx.skills.list({ scope:handle.agent,cwd:process.cwd(), signal:AbortSignal.timeout(3000) })
          const roles = rows.filter(row => row.name === 'standard-dsh-build')
          require('node:fs').writeFileSync('seen.json',JSON.stringify(roles.map(row => row.description)))
          process.exit(0)
        }, 1200)
      }}
    `)
    writeFileSync(join(cwd,'probe.yml'), '- insert:\n    - id: factory-check\n      name: ' + JSON.stringify(probe) + '\n')
    execFileSync('dsh',['web','--patch','./probe.yml','--no-open','--host','127.0.0.1','--port','0'],opts)
    const team = JSON.parse(read(join(source,'teams/standard.json')))
    assert.deepEqual(JSON.parse(read(join(cwd,'seen.json'))),[team.roles.build.description])
  })
