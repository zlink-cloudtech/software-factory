import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, renameSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { checked, scenario } from './fixture.mjs'

async function rejected(x, code) {
  x.commit()
  await assert.rejects(x.start(), { code })
  assert.equal(x.store.latest(), null)
  assert.deepEqual(x.store.history(), [])
}

test('a tracked shell check takes precedence and stays fixed through repair', async t => {
  const commands = []
  const x = scenario(t, { check: async command => {
    commands.push(command)
    return checked(commands.length === 1 ? 1 : 0)
  } })
  mkdirSync(join(x.root, 'scripts'))
  x.write('scripts/check', '#!/bin/sh\n  # tests\n  node --test # run the suite\n')
  x.write('package.json', '{"scripts":{"check":"node --check sum.js","test":"node --test"}}')
  x.commit()
  assert.equal((await x.start()).command, 'sh scripts/check')
  for (const stage of ['confirm_spec', 'architect', 'design_review', 'build', 'check', 'repair', 'check', 'review']) {
    assert.equal((await x.step()).run.stage, stage)
  }
  assert.deepEqual(commands, ['sh scripts/check', 'sh scripts/check'])
  assert.deepEqual(x.store.latest().candidates.map(c => c.check.command), commands)
})

test('npm run check precedes npm test and only tracked entries count', async t => {
  const x = scenario(t)
  x.write('.gitignore', 'scripts/check\n')
  mkdirSync(join(x.root, 'scripts'))
  x.write('scripts/check', 'node --test\n')
  x.write('package.json', '{"scripts":{"check":"node --check sum.js","test":"node --test"}}')
  x.commit()
  assert.equal((await x.start()).command, 'npm run check')
  const fallback = scenario(t)
  assert.equal((await fallback.start()).command, 'npm test')
})

test('an empty, blank or comment-only shell check prevents npm fallback', async t => {
  const x = scenario(t)
  mkdirSync(join(x.root, 'scripts'))
  for (const script of ['', ' \t\r\n  ', '#!/bin/sh\n', '  # test\r\n\t# node --test\n\n# done']) {
    x.write('scripts/check', script)
    await rejected(x, 'CHECK_MISSING')
  }
})

test('a missing, malformed or unusable manifest cannot start a run', async t => {
  const x = scenario(t)
  for (const manifest of ['{', '{}', '{"scripts":{"check":true,"test":"  "}}']) {
    x.write('package.json', manifest)
    await rejected(x, 'CHECK_MISSING')
  }
  x.git('rm', 'package.json')
  await rejected(x, 'CHECK_MISSING')
})

test('symbolic and hard links cannot supply either check entry', async t => {
  for (const link of [symlinkSync, linkSync]) {
    const shell = scenario(t)
    mkdirSync(join(shell.root, 'scripts'))
    link(join(shell.root, 'sum.js'), join(shell.root, 'scripts/check'))
    await rejected(shell, 'UNSAFE_PATH')
    const npm = scenario(t)
    const file = join(npm.root, 'package.json')
    const target = join(npm.root, 'manifest.json')
    renameSync(file, target)
    link(target, file)
    await rejected(npm, 'UNSAFE_PATH')
  }
})
