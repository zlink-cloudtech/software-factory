import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { permissionFor, ROLES, WORKER_BOUNDARY } from '../src/contract.mjs'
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
  assert.ok(patch.startsWith(dshPatch()))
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

test('DSH native preset roster follows team source, role permissions and explicit delegation', t => {
  const { directory } = isolate(t)
  const patch = read(join(directory, 'cordis.patch.yml'))
  const team = JSON.parse(read(join(source, 'teams/standard.json')))
  const configs = yaml => yaml.split('\n').filter(line => line.startsWith('      config: {'))
    .map(line => JSON.parse(line.slice('      config: '.length).replace('!!js ','')))
  const [lead, ...children] = configs(patch)
  const namespace = 'software-factory.standard'
  const ids = ROLES.map(name => namespace + '.' + name)
  assert.equal(lead.id, namespace)
  assert.deepEqual(children.map(child => child.id), ids)
  const plugin = (row, id) => row.plugins.find(p => p.name === '@deepseek-ai/dsh-' + id)
  const delegation = plugin(lead, 'tool-subagent').config
  assert.equal(delegation.provider, 'spawn')
  assert.deepEqual(delegation.allowedAgentPresets, ids.filter(id => !id.endsWith('.approve')))
  assert.equal(delegation.agentPreset, namespace + '.tech')
  for (const row of [lead, ...children]) {
    const role = row === lead ? 'coordinator' : row.id.split('.').at(-1)
    const prefix = plugin(row, 'persona').config.prefix
    assert.ok(prefix.includes((row === lead ? team.coordinator : team.roles[role]).prompt))
    assert.ok(prefix.includes(WORKER_BOUNDARY))
    assert.ok(prefix.includes('standard-dsh-' + role))
    assert.deepEqual(plugin(row,'tool-skill').config.excludedSkills,role==='approve' ? [] : ['standard-dsh-approve'])
    if (row !== lead) assert.equal(plugin(row, 'tool-subagent'), undefined)
    const writable = permissionFor(role) === 'workspace-write'
    assert.deepEqual(plugin(row, 'tool-fs').config, { write: writable, edit: writable })
    assert.equal(!!plugin(row, 'tool-bash'), writable)
  }
  // Custom roles, including multi-line prompt data, are scoped to their own team.
  const probe = { name:'probe', prompt:'quoted "abc"\n- insert: !!js bad()', description:'Sample' }
  const extra = dshPatch({
    id:'another', coordinator:team.coordinator,
    roles:[...ROLES.map(name => ({ name, ...team.roles[name] })), probe]
  })
  const other = configs(extra)
  assert.equal(other.at(-1).id, 'software-factory.another.probe')
  assert.ok(plugin(other.at(-1), 'persona').config.prefix.startsWith(probe.prompt))
  assert.ok(!plugin(other[0], 'tool-subagent').config.allowedAgentPresets.includes(other.at(-1).id))
  assert.equal(extra.match(/^- insert:/gm).length, 1)
})

test('DSH installer passes one absolute link argument and suppresses private diagnostics', t => {
  const { home, directory } = isolate(t)
  process.env.PATH = home
  const command = join(home, 'dsh')
  writeFileSync(command, '#!' + process.execPath + '\n' + String.raw`
    const fs = require('node:fs')
    const path = require('node:path')
    const args = process.argv.slice(2)
    const name = 'software-factory-standard-dsh'
    const dump = args[2] === '--dump-config'
    const target = path.join(process.env.DSH_HOME,'profiles',dump ? args[1] : args[2])
    const link = path.join(target,'node_modules',name)
    if (dump) {
      const rows = fs.readFileSync(path.join(link,'cordis.patch.yml'),'utf8')
      const patch = path.join(target,'cordis.patch.yml')
      const mode = fs.existsSync(patch) && fs.readFileSync(patch,'utf8')
      console.log('# == ' + name)
      console.log("- id: software-factory-standard-skills\n  name: '@deepseek-ai/dsh-skill-filesystem'")
      if (mode === 'post' && process.env.DSH_HOME === path.join(__dirname,'.dsh')) {
        console.log('PRIVATE')
        process.exit(0)
      }
      for (const [,id] of rows.matchAll(/^    - id: preset-(.+)$/gm)) {
        if (mode === 'missing' && id.endsWith('.tech')) continue
        console.log('- id: preset-' + id + "\n  name: '@deepseek-ai/dsh-agent-preset'\n  config:\n    id: " + id)
        if (mode === 'disabled' && id.endsWith('.review')) console.log('  disabled: true')
      }
      console.log('# == PRIVATE')
      console.log("- id: other\n  name: '@deepseek-ai/dsh-agent-preset'\n  config:\n    id: " +
        (mode === 'collision' ? 'software-factory.standard.tech' : 'mine'))
      process.exit(0)
    }
    fs.writeFileSync(path.join(__dirname,'args'),JSON.stringify({args,cwd:process.cwd()}))
    fs.mkdirSync(path.dirname(link), {recursive:true})
    fs.symlinkSync(args[4].slice('link:'.length), link)
    fs.writeFileSync(path.join(target,'package.json'),JSON.stringify({dependencies:{[name]:args[4]},dsh:{profile:{bundles:[name]}}}))
  `, {mode:0o755})
  const user = join(process.env.DSH_HOME, 'profiles', 'headless')
  mkdirSync(user, { recursive:true })
  for (const mode of ['collision','disabled','missing']) {
    const patch = join(user,'cordis.patch.yml')
    writeFileSync(patch, mode)
    assert.throws(() => installDsh({ directory, profile:'headless' }), err =>
      err.message.includes('无法确认 DSH 预设') && !err.message.includes('PRIVATE') && !err.message.includes(home))
    assert.equal(read(patch), mode)
    assert.equal(existsSync(join(home,'args')), false)
  }
  writeFileSync(join(user,'cordis.patch.yml'), 'unrelated')
  const result = installDsh({ directory, profile:'headless' })
  assert.equal(result.registered, true)
  const {args, cwd} = JSON.parse(read(join(home, 'args')))
  assert.deepEqual(args, ['plugin','--profile','headless','add','link:' + directory])
  assert.notEqual(cwd, directory)
  assert.notEqual(cwd, process.cwd())
  assert.equal(existsSync(join(directory, 'pnpm-lock.yaml')), false)
  const web = join(process.env.DSH_HOME,'profiles','web')
  mkdirSync(web, { recursive:true })
  writeFileSync(join(web,'cordis.patch.yml'), 'post')
  assert.throws(() => installDsh({ directory }), err =>
    err.message.includes('无法确认 DSH 预设') && !err.message.includes('PRIVATE'))
  assert.equal(realpathSync(join(web,'node_modules',result.packageName)), directory)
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
      const userFile = join(home,'.dsh/profiles',profile,'cordis.patch.yml')
      const userPatch = [
        '- insert:',
        '    - id: preset-mine',
        "      name: '@deepseek-ai/dsh-agent-preset'",
        '      config: { id: mine, plugins: [] }',
        ''
      ].join('\n')
      const registration = join(home,'.dsh/profiles',profile,'package.json')
      const prior = read(registration)
      for (const conflict of [
        userPatch.replace('id: mine', 'id: software-factory.standard.review'),
        userPatch.replace('id: mine', 'id: mine, name: "Software Factory · standard"'),
        '- id: preset-software-factory.standard.tech\n  disabled: true\n'
      ]) {
        writeFileSync(userFile, conflict)
        assert.throws(() => installDsh({ directory, profile }), /无法确认 DSH 预设/)
        assert.equal(read(userFile), conflict)
        assert.equal(read(registration), prior)
      }
      writeFileSync(userFile, userPatch)
      assert.deepEqual(installDsh({ directory, profile }), first)
      assert.equal(read(userFile), userPatch)
      const config = JSON.parse(read(join(home,'.dsh/profiles',profile,'package.json')))
      assert.equal(config.dsh.profile.bundles.filter(x => x === first.packageName).length, 1)
      const dump = execFileSync('dsh', [profile,'--dump-config'], opts)
      assert.match(dump, /software-factory-standard-skills[\s\S]+customSkillDirs:[\s\S]+software-factory-standard-dsh\/package.json/)
    }
    // Read the host registry through a temporary diagnostic plugin. No model calls.
    const probe = join(home,'probe.cjs')
    writeFileSync(probe, String.raw`
      module.exports = { name:'factory-skill-check', inject:['skills','agentPresets','agents','tools','agentTeams'], apply(ctx) {
        setTimeout(async () => {
          const rows = await ctx.skills.list({ cwd:process.cwd(), signal:AbortSignal.timeout(3000) })
          const names = rows.map(row=>row.name).filter(name=>name.startsWith('standard-dsh-') || name.startsWith('factory-')).sort()
          const presets = await ctx.agentPresets.list()
          const selected = {}
          if (ctx.agentPresets.defaultId === 'standard') {
            for (const {id} of presets.filter(row => row.id.startsWith('software-factory.') || row.id==='standard' || row.id==='mine')) {
              const handle = await ctx.agents.create({ sessionId:'test-' + id, cwd:process.cwd(),
                setup:scope => ctx.agentPresets.mount(scope,id).then(() => undefined) })
              await ctx.agentTeams.setEnabled(handle.agent,true)
              const tools = ctx.tools.getAll(handle.agent)
              const skills = await ctx.skills.list({scope:handle.agent,cwd:process.cwd(),signal:AbortSignal.timeout(3000)})
              selected[id] = { skills:skills.map(s=>s.name).filter(s=>s.startsWith('standard-dsh-') || s.startsWith('factory-')).sort(), tools:tools.map(tool => tool.name),
                choices:tools.find(t => t.name === 'subagent')?.parameters.properties.agent_preset?.enum }
              await handle.dispose()
            }
          }
          require('node:fs').writeFileSync('roles.json',JSON.stringify({ names, presets, selected,
            defaultId:ctx.agentPresets.defaultId }))
          process.exit(0)
        }, 1200)
      }}
    `)
    const ids = ['software-factory.standard', ...ROLES.map(role => 'software-factory.standard.' + role)]
    for (const profile of ['web','headless']) {
      const web = profile === 'web'
      const disableRun = web ? '' : '- id: headless-runner\n  disabled: true\n'
      const args = web ? ['--no-open','--host','127.0.0.1','--port','0'] : ['offline']
      writeFileSync(join(home,'probe.yml'),
        '- insert:\n    - id: factory-check\n      name: ' + JSON.stringify(probe) + '\n' + disableRun)
      const result = spawnSync('dsh', [profile,'--patch','./probe.yml',...args],
        { ...opts, stdio:["ignore","pipe","pipe"], killSignal:'SIGKILL' })
      assert.equal(result.status, 0, result.stderr?.slice(-1300))
      const { names, presets, selected, defaultId } = JSON.parse(read(join(home,'roles.json')))
      assert.equal(defaultId, web ? 'standard' : undefined)
      assert.ok(presets.some(row => row.id === 'mine'))
      assert.deepEqual(presets.filter(row => row.id.startsWith('software-factory.') && !row.broken)
        .map(row => row.id).sort(), [...ids].sort())
      assert.deepEqual(web ? selected[ids[0]].skills : names,
        ['factory-docs','factory-mcp-builder','factory-readme-creator','factory-skill-creator','factory-spec',
          ...['coordinator', ...ROLES].sort().map(role => 'standard-dsh-' + role)])
      if (web) {
        assert.deepEqual(selected.standard.skills,[])
        assert.deepEqual(selected.mine.skills,[])
        assert.deepEqual(selected[ids[0]].choices, ids.slice(1).filter(id => !id.endsWith('.approve')))
        assert.ok(selected[ids[0]].tools.includes('team_task_create'))
        for (const id of ids) {
          const { tools } = selected[id]
          assert.ok(tools.includes('skill'))
          assert.equal(tools.includes('subagent'), id === ids[0])
          assert.equal(tools.includes('write'), permissionFor(id.split('.').at(-1)) === 'workspace-write')
        }
      }
    }
  })

test('real CLI preflights both first install and refresh, preserving custom profiles and registration',
  {skip:process.env.FACTORY_TEST_DSH!=='1',timeout:60000},t=>{
    const {home}=isolate(t)
    const cwd=join(home,'project')
    mkdirSync(cwd)
    const cli=(...args)=>spawnSync(process.execPath,[join(source,'bin/factory.mjs'),...args],
      {cwd,encoding:'utf8',timeout:20000})
    const web=join(process.env.DSH_HOME,'profiles','web')
    const pkg=join(web,'package.json')
    const patch=join(web,'cordis.patch.yml')
    const name=dshPackageName()
    execFileSync('dsh',['--profile','web','--dump-config'],{cwd,stdio:'ignore'})
    const baseline=read(pkg)
    const conflict='- insert:\n    - id: user-preset\n      name: "@deepseek-ai/dsh-agent-preset"\n      config: {id: custom, name: "Software Factory · standard", plugins: []}\n'
    writeFileSync(patch,conflict)
    const failed=cli('install','dsh')
    assert.notEqual(failed.status,0)
    assert.match(failed.stderr,/同名/)
    assert.equal(existsSync(join(cwd,'.factory')),false)
    assert.equal(read(pkg),baseline)
    const custom=conflict.replace('Software Factory · standard','Mine')
    writeFileSync(patch,custom)
    const installed=cli('install','dsh')
    assert.equal(installed.status,0,installed.stderr)
    const receipt=read(pkg)
    const files=[pkg,patch,join(web,'pnpm-lock.yaml'),join(cwd,'.factory','installs','dsh.json'),
      join(cwd,'.factory','tools','dsh','cordis.patch.yml')]
    const snapshot=()=>files.map(read)
    const before=snapshot()
    for (let i=0;i<2;i++) {
      assert.equal(cli('install','dsh').status,0)
      assert.equal(cli('update','agents','dsh').status,0)
      assert.deepEqual(snapshot(),before)
    }
    const changed=JSON.parse(receipt)
    changed.dependencies[name]='link:../foreign'
    for (const [file,corrupt] of [[patch,conflict],[patch,'- id: preset-software-factory.standard\n  disabled: true\n'],
      [pkg,JSON.stringify(changed)],[files.at(-1),'# user edit']]) {
      const original=read(file)
      writeFileSync(file,corrupt)
      const prior=snapshot()
      for (const cmd of [['install','dsh'],['update','agents','dsh']]) {
        assert.notEqual(cli(...cmd).status,0)
        assert.deepEqual(snapshot(),prior)
      }
      writeFileSync(file,original)
    }
    const other=join(home,'another')
    mkdirSync(other)
    const collision=spawnSync(process.execPath,[join(source,'bin/factory.mjs'),'install','dsh'],{cwd:other,encoding:'utf8'})
    assert.match(collision.stderr,/归属不明/)
    assert.ok(!existsSync(join(other,'.factory')))
    assert.deepEqual(snapshot(),before)
    assert.equal(cli('install','dsh','--profile','headless').status,0)
    assert.deepEqual(snapshot(),before)
    execFileSync('dsh',['plugin','--profile','web','remove',name],{cwd,stdio:'ignore'})
    assert.equal(read(patch),custom)
    assert.ok(!JSON.parse(read(pkg)).dsh.profile.bundles.includes(name))
    assert.ok(JSON.parse(read(join(web,'..','headless','package.json'))).dsh.profile.bundles.includes(name))
  })
