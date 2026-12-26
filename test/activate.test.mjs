import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from '../src/build.mjs'
import { install } from '../src/install.mjs'
import { activate } from '../src/adapters/activate.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const token = 'ap1-' + 'b'.repeat(32)
const catalog = '.agents/plugins/marketplace.json'
const read = path => readFileSync(path, 'utf8')

function fixture(t, target, { mock = true, foreign = false } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'factory activate ')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'project with space')
  mkdirSync(root)
  const bin = join(home, 'bin')
  mkdirSync(bin)
  const codex = join(home, '.codex')
  mkdirSync(codex)
  for (const [key,value] of Object.entries({
    HOME:home, CODEX_HOME:codex, XDG_CONFIG_HOME:join(home,'.config'), XDG_CACHE_HOME:join(home,'.cache'),
    ...(mock ? { PATH:bin } : {})
  })) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
    process.env[key] = value
  }
  if (foreign) {
    mkdirSync(join(root,'.agents/plugins'),{recursive:true})
    writeFileSync(join(root, catalog), JSON.stringify({ name:'software-factory', plugins:[{
      name:'factory-standard', source:{source:'local',path:'./other'}
    }] }))
  }
  const bundle = build(source, join(home,'out'))[target]
  install(root, bundle.dir, target)
  if (mock) writeFileSync(join(bin,target), '#!' + process.execPath + '\n' + String.raw`
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    fs.appendFileSync('calls',JSON.stringify(args)+'\n')
    if (fs.existsSync('fail')) { console.error('PRIVATE'); process.exit(3) }
    if (args[1] === 'install') {
      const pluginKey = 'software-factory.factory-standard'
      if (!args.includes('--approve')) {
        const approvalFingerprint = fs.existsSync('invalid') ? 'ap1-fake;PRIVATE' : 'ap1-' + 'b'.repeat(32)
        console.error(JSON.stringify({ok:false,error:{code:'approval_required',message:'PRIVATE',
          data:{ action:'install',pluginKey,source:{path:args[2]},approvalFingerprint }}}))
        process.exit(1)
      }
      console.log(JSON.stringify({ok:true,result:{pluginKey,private:'PRIVATE'}}))
    }
  `, { mode:0o755 })
  return {root, target}
}

test('activation preview needs no project and only accepts explicit Orca approvals', () => {
  for (const target of ['codex','orca']) {
    const plan = activate({target,dryRun:true})
    assert.equal(plan.dryRun,true)
    assert.ok(plan.commands[0].startsWith(target + ' plugin'))
  }
  assert.throws(() => activate({target:'codex',approve:token,dryRun:true}), /approve/)
  assert.throws(() => activate({target:'orca',approve:'bad',dryRun:true}), /approve/)
})

test('Codex registers the project before enabling exactly its local plugin', t => {
  const args = fixture(t,'codex')
  assert.deepEqual(activate(args),{target:'codex',activated:true,plugin:'factory-standard@software-factory'})
  assert.deepEqual(read(join(args.root,'calls')).trim().split('\n').map(line => JSON.parse(line)),[
    ['plugin','marketplace','add',args.root], ['plugin','add','factory-standard@software-factory']
  ])
})

test('unmanaged, edited or augmented plugins never invoke the native CLI', t => {
  const args = fixture(t,'codex',{foreign:true})
  const {root} = args
  const refuse = () => {
    assert.throws(() => activate(args),/拒绝激活/)
    assert.equal(existsSync(join(root,'calls')),false)
  }
  refuse()
  const replacement = { name:'software-factory', plugins:[{
    name:'factory-standard',source:{source:'local',path:'./.factory/tools/codex'},
    policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Developer Tools'
  }] }
  writeFileSync(join(root,catalog),JSON.stringify(replacement,null,2)+'\n')
  refuse() // byte-identical but not managed by this installation
})

test('untracked hooks are rejected before native discovery', t => {
  const args = fixture(t,'codex')
  writeFileSync(join(args.root,'.factory/tools/codex/hooks.json'),'{}')
  assert.throws(() => activate(args),/拒绝激活/)
  assert.equal(existsSync(join(args.root,'calls')),false)
})

test('a matching recorded digest cannot authorize a modified marketplace source or policy', t => {
  const args = fixture(t,'codex')
  const path = join(args.root,catalog)
  const recordPath = join(args.root,'.factory/installs/codex.json')
  const record = JSON.parse(read(recordPath))
  const original = read(path)
  for (const edit of [
    item => { item.source.path = './other' },
    item => { item.policy.installation = 'INSTALLED_BY_DEFAULT' },
    item => { item.name = 'replacement' }
  ]) {
    const edited = JSON.parse(original)
    edit(edited.plugins[0])
    const bytes = JSON.stringify(edited,null,2)+'\n'
    writeFileSync(path,bytes)
    record.hashes[catalog] = createHash('sha256').update(bytes).digest('hex')
    writeFileSync(recordPath,JSON.stringify(record))
    assert.throws(() => activate(args), /拒绝激活/)
    assert.equal(existsSync(join(args.root,'calls')),false)
  }
})

test('Orca fingerprint is only surfaced for a matching request, never approved automatically', t => {
  const args = fixture(t,'orca')
  const calls = () => read(join(args.root,'calls')).trim().split('\n').map(line => JSON.parse(line))
  const installArgs = ['plugin','install',join(args.root,'.factory/tools/orca'),'--json']
  assert.throws(() => activate(args), err => err.message.endsWith('--approve '+token) && !err.message.includes('PRIVATE'))
  assert.deepEqual(calls(), [installArgs])
  assert.deepEqual(activate({...args,approve:token}),{target:'orca',activated:true,plugin:'software-factory.factory-standard'})
  assert.deepEqual(calls()[1], [...installArgs,'--approve',token])
  for (const name of ['invalid','fail']) {
    writeFileSync(join(args.root,name),'x')
    assert.throws(() => activate(args),err => !/ap1-|PRIVATE/.test(err.message))
  }
})

test('real Codex activates repeatedly within temporary HOME and CODEX_HOME',
  {skip:process.env.FACTORY_TEST_CODEX !== '1'}, t => {
    const args = fixture(t,'codex',{mock:false})
    assert.equal(activate(args).activated,true)
    assert.equal(activate(args).activated,true)
    assert.match(read(join(process.env.CODEX_HOME,'config.toml')), /factory-standard@software-factory/)
  })
