import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { manageProfile } from '../src/cli/profile.mjs'
import { BUNDLE, DSH_VERSION, PRESET } from '../src/contract.mjs'

const directory = realpathSync(fileURLToPath(new URL('../src/dsh/', import.meta.url)))
const defaults = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const preset = '@deepseek-ai/dsh-agent-preset'
const factory = {
  id: 'preset-' + PRESET, name: preset,
  config: { id: PRESET, name: 'Factory', plugins: [{ id: 'factory-tools', name: BUNDLE }] }
}
const section = (name, rows) => '# == ' + name + '\n' + JSON.stringify(rows) + '\n'
const conflict = { code: 'PROFILE_CONFLICT' }

// The npm layout and PATH are private to this test process. The parser double
// decodes the fixture's JSON subset of YAML and the packaged patch explicitly.
function fixture(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'factory profile-')))
  const bin = join(temp, 'bin'), home = join(temp, 'dsh')
  const profile = join(home, 'profiles', 'web'), manifest = join(profile, 'package.json')
  const host = join(temp, 'node_modules', '@deepseek-ai/dsh')
  const binary = join(host, 'lib/bin.js'), pnpm = join(bin, 'pnpm')
  const shadow = join(host, 'node_modules', BUNDLE)
  const parser = join(host, 'node_modules/@deepseek-ai/cordis-plugin-include/index.js')
  const previous = process.env
  process.env = { PATH: bin, TMPDIR: temp, HOME: temp, DSH_HOME: home }
  t.after(() => { process.env = previous; rmSync(temp, { recursive: true, force: true }) })
  for (const path of [bin, dirname(binary), dirname(parser), dirname(shadow)]) mkdirSync(path, { recursive: true })
  symlinkSync(process.execPath, join(bin, 'node'))
  symlinkSync(process.execPath, pnpm)
  symlinkSync(binary, join(bin, 'dsh'))
  symlinkSync(directory, shadow, 'dir')
  const source = readFileSync(join(directory, 'cordis.patch.yml'), 'utf8')
  writeFileSync(parser, `
exports.parseEntryYaml = text => text === ${JSON.stringify(source)}
  ? ${JSON.stringify([{ insert: [factory] }])}
  : JSON.parse(text.slice(text.indexOf('\\n') + 1))
`)
  const output = join(host, 'dump')
  writeFileSync(output, section(BUNDLE, [factory]))
  writeFileSync(binary, `#!/usr/bin/env node
const fs = require('node:fs'), { join } = require('node:path')
const home = process.env.DSH_HOME, profile = join(home, 'profiles/web')
const manifest = join(profile, 'package.json'), bundle = ${JSON.stringify(BUNDLE)}
const [command, flag, target, action, name] = process.argv.slice(2)
if (command === '--version') console.log(${JSON.stringify(DSH_VERSION)})
else if (command === 'web' && flag === '--dump-config') {
  console.log(fs.readFileSync(join(__dirname, '../dump'), 'utf8'))
  for (const dir of [home, profile]) {
    const patch = join(dir, 'cordis.patch.yml')
    if (fs.existsSync(patch)) console.log(fs.readFileSync(patch, 'utf8'))
  }
} else if (command === 'plugin' && flag === '--profile' && target === 'web' && action === 'remove' && name === bundle) {
  const pkg = JSON.parse(fs.readFileSync(manifest))
  pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(b => b !== bundle)
  delete pkg.dependencies[bundle]
  fs.unlinkSync(join(profile, 'node_modules', bundle))
  fs.writeFileSync(manifest, JSON.stringify(pkg))
} else process.exit(1)
`, { mode: 0o755 })
  function configure(bundles) {
    mkdirSync(profile, { recursive: true })
    const pkg = { dsh: { profile: { bundles } } }
    if (bundles?.includes(BUNDLE)) {
      pkg.dependencies = { [BUNDLE]: 'link:' + directory }
      const link = join(profile, 'node_modules', BUNDLE)
      mkdirSync(dirname(link), { recursive: true })
      symlinkSync(directory, link, 'dir')
    }
    writeFileSync(manifest, JSON.stringify(pkg))
  }
  return { home, profile, manifest, shadow, output, configure, pnpm }
}

test('only a missing manifest receives defaults, existing Web layers must occur once in order', t => {
  const { home, configure, manifest } = fixture(t)
  assert.equal(manageProfile('install', true).wouldChange, true)
  assert.equal(existsSync(home), false)
  const [base, web] = defaults
  for (const bundles of [undefined, null, [], [base], [web], [web, base], [base, base, web], [base, web, web]]) {
    configure(bundles)
    const original = readFileSync(manifest, 'utf8')
    assert.throws(() => manageProfile('install'), conflict)
    assert.equal(readFileSync(manifest, 'utf8'), original)
  }
  configure([base, 'another-bundle', web])
  assert.equal(manageProfile('install', true).wouldChange, true)
  configure([base, BUNDLE, web])
  assert.throws(() => manageProfile('doctor'), conflict)
})

test('preset collisions ignore field order and row ids and include nested plugins and groups', t => {
  const { home, profile, configure } = fixture(t)
  configure(defaults)
  const duplicate = { name: preset, id: 'custom', config: { id: PRESET, name: 'Factory', plugins: [] } }
  for (const row of [
    duplicate,
    { name: preset, config: { name: 'Factory', id: 'other', plugins: [] } },
    { name: preset, config: { id: PRESET, plugins: [] } },
    { name: preset, config: { id: PRESET + '.old', plugins: [] } },
    { name: preset, config: { id: 'Factory', plugins: [] } },
    { name: 'other', id: factory.id },
    { name: 'group', group: true, config: [{ name: 'cordis:group', config: [duplicate] }] },
    { name: preset, config: { id: 'other', plugins: [duplicate] } }
  ]) {
    const patch = join(profile, 'cordis.patch.yml')
    const original = section('private fixture', [row])
    writeFileSync(patch, original)
    assert.throws(() => manageProfile('install'), conflict)
    assert.equal(readFileSync(patch, 'utf8'), original)
  }
  writeFileSync(join(profile, 'cordis.patch.yml'), section('other', [{ name: preset, config: { id: 'other' } }]))
  assert.equal(manageProfile('install', true).wouldChange, true)
  writeFileSync(join(home, 'cordis.patch.yml'), section('home', [duplicate]))
  assert.throws(() => manageProfile('doctor'), conflict)
})

test('only the exact packaged preset from its own unmodified source is accepted', t => {
  const { configure, output } = fixture(t)
  configure([...defaults, BUNDLE])
  assert.equal(manageProfile('doctor').installed, true)
  for (const dump of [
    section('other', [factory]),
    section(BUNDLE + ', patched by user', [factory]),
    section(BUNDLE, [factory]) + section(BUNDLE, [factory]),
    section(BUNDLE, [{ ...factory, disabled: true }]),
    section(BUNDLE, [{ ...factory, config: { ...factory.config, plugins: [] } }]),
    '# == private fixture\ninvalid private settings'
  ]) {
    writeFileSync(output, dump)
    assert.throws(() => manageProfile('doctor'), conflict)
  }
})

test('an installation package can shadow an owned link even with identical dumps', t => {
  const { shadow, configure } = fixture(t)
  configure([...defaults, BUNDLE])
  assert.equal(manageProfile('install').changed, false)
  rmSync(shadow)
  mkdirSync(shadow)
  writeFileSync(join(shadow, 'package.json'), JSON.stringify({ name: BUNDLE, exports: {} }))
  assert.throws(() => manageProfile('install', true), conflict)
  assert.throws(() => manageProfile('doctor'), conflict)
  assert.equal(manageProfile('uninstall').changed, true)
  assert.equal(manageProfile('uninstall').changed, false)
})

test('uninstall can remove an owned registration from an incomplete Web profile', t => {
  const { configure, manifest, profile } = fixture(t)
  configure([defaults[0], BUNDLE])
  assert.throws(() => manageProfile('doctor'), conflict)
  assert.equal(manageProfile('uninstall', true).wouldChange, true)
  assert.equal(manageProfile('uninstall').installed, false)
  assert.deepEqual(JSON.parse(readFileSync(manifest)).dsh.profile.bundles, [defaults[0]])
  configure([defaults[0], BUNDLE])
  const link = join(profile, 'node_modules', BUNDLE)
  rmSync(link)
  assert.throws(() => manageProfile('uninstall'), conflict)
  symlinkSync(dirname(directory), link, 'dir')
  assert.throws(() => manageProfile('uninstall'), conflict)
  assert.equal(realpathSync(link), dirname(directory))
})

test('pnpm is required only when the corresponding install or removal needs a change', t => {
  const { pnpm, home, configure } = fixture(t)
  rmSync(pnpm)
  writeFileSync(pnpm, 'not executable', { mode: 0o600 })
  const missing = { code: 'PNPM_MISSING' }
  assert.throws(() => manageProfile('install'), missing)
  assert.throws(() => manageProfile('install', true), missing)
  assert.throws(() => manageProfile('doctor'), missing)
  assert.equal(manageProfile('uninstall').changed, false)
  assert.equal(existsSync(home), false)
  configure([...defaults, BUNDLE])
  assert.equal(manageProfile('install').changed, false)
  assert.equal(manageProfile('doctor').installed, true)
  assert.throws(() => manageProfile('uninstall', true), missing)
  assert.throws(() => manageProfile('uninstall'), missing)
  assert.equal(manageProfile('doctor').installed, true)
})

test('pnpm preflight rejects a shell-only launcher without running it or modifying the profile', t => {
  const { pnpm, home, configure, manifest } = fixture(t)
  const missing = { code: 'PNPM_MISSING' }
  const script = 'echo invoked > "$HOME/invoked"\n'
  rmSync(pnpm)
  writeFileSync(pnpm, script, { mode: 0o755 })
  assert.throws(() => manageProfile('install', true), missing)
  assert.throws(() => manageProfile('install'), missing)
  assert.throws(() => manageProfile('doctor'), missing)
  assert.equal(existsSync(home), false)
  configure([...defaults, BUNDLE])
  const original = readFileSync(manifest, 'utf8')
  assert.equal(manageProfile('doctor').installed, true)
  assert.throws(() => manageProfile('uninstall'), missing)
  writeFileSync(pnpm, '#!/bin/sh\n' + script)
  assert.equal(manageProfile('uninstall', true).wouldChange, true)
  assert.equal(readFileSync(manifest, 'utf8'), original)
  assert.equal(existsSync(join(process.env.HOME, 'invoked')), false)
})
