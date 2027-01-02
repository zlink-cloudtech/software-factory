import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { project } from './fixture.mjs'
import { configCommand } from '../src/cli/config.mjs'
import { format } from '../src/cli/diagnostics.mjs'
import { validateConfig } from '../src/core/models.mjs'
import { localConfigPath } from '../src/dsh/config.mjs'
import { agentOptions, resolveModel, routeId } from '../src/dsh/models.mjs'
import { settings } from '../src/dsh/settings.mjs'
import { updateConfig } from '../src/local/config.mjs'

function isolated(t) {
  const { home, env } = project(t)
  for (const key of ['HOME', 'DSH_HOME']) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
    process.env[key] = env[key]
  }
  return join(home, '.software-factory', 'config.json')
}

const review = 'roles.review.model'
const config = model => ({ version: 1, roles: { review: { model } } })
const preview = () => configCommand(['show', '--agent', 'dsh'])
const api = body => settings(new Request('http://localhost/api/software-factory/models', body && {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
}))

test('global settings are sparse, private and independent of the repository and DSH', t => {
  const path = isolated(t)
  assert.deepEqual(configCommand([]).config, { version: 1, roles: {} })
  assert.equal(existsSync(path), false)
  assert.equal(preview().models.length, 5)
  assert.ok(preview().models.every(row => row.source === 'session' && row.model === '<session>'))
  assert.match(format(preview()), /在线宿主/)
  configCommand(['set', review, 'open/org/model:free'])
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(path)), config('open/org/model:free'))
  assert.equal(configCommand(['get', review]).value, 'open/org/model:free')
  assert.deepEqual(agentOptions('open/org/model:free'), { provider: 'open', model: 'org/model:free' })
  assert.equal(preview().models.find(row => row.role === 'review').source, 'global')
  assert.equal(configCommand(['unset', review]).value, null)
  assert.equal(existsSync(localConfigPath()), false)
  for (const args of [['show', '--agent', 'unknown'], ['set', 'defaults.model', 'a/b'],
    ['set', review, '<session>'], ['set', review, 'bad'], ['get', review, 'x'], ['unset', 'roles.fake.model']]) {
    assert.throws(() => configCommand(args), { code: 'INVALID_INPUT' })
  }
})

test('invalid settings, links and conflicting writers never overwrite the existing file', t => {
  const path = isolated(t)
  for (const value of [{ version: 2, roles: {} }, config('<session>'), config('a/'), config('a/b\ntext'),
    config('@provider/model'), config('~provider/model'), config('a//model'), config('a/' + 'x'.repeat(255)),
    { ...config('a/b'), defaults: {} }, { version: 1, roles: [] }, config('https://proxy/key')]) {
    assert.throws(() => validateConfig(value), { code: 'CONFIG_INVALID' })
  }
  updateConfig(() => config('a/b'))
  writeFileSync(path + '.lock', 'in progress')
  assert.throws(() => configCommand(['unset', review]), { code: 'CONFIG_BUSY' })
  assert.equal(configCommand(['get', review]).value, 'a/b')
  writeFileSync(path, '{')
  assert.throws(() => configCommand([]), { code: 'CONFIG_INVALID' })
  const alias = path + '.alias'
  symlinkSync(path, alias)
  assert.throws(() => updateConfig(() => config('a/b'), alias), { code: 'CONFIG_INVALID' })
  assert.equal(readFileSync(path, 'utf8'), '{')
})

test('Web edits only the profile, guards stale saves, explicitly bypasses global and restores inheritance', async t => {
  isolated(t)
  updateConfig(() => config('global/reviewer'))
  const initial = await (await api()).json()
  assert.deepEqual(initial.global, config('global/reviewer'))
  const post = local => api({ revision: initial.revision, local })
  assert.equal((await post(config('invalid'))).status, 400)
  const saved = await (await post(config('<session>'))).json()
  assert.equal((await post(config('other/old'))).status, 409)
  assert.equal(preview().models.find(row => row.role === 'review').source, 'session')
  const bypass = await resolveModel({}, parent, 'review', signal)
  assert.equal(bypass.resolvedModel, 'current/main')
  assert.equal(bypass.fallback, false)
  assert.equal((await api({ revision: saved.revision, local: initial.local })).status, 200)
  assert.equal(preview().models.find(row => row.role === 'review').source, 'global')
  assert.deepEqual(configCommand([]).config, initial.global)
})

const signal = new AbortController().signal
const parent = { model: { current: () => ({ provider: 'current', model: 'main' }) } }

for (const [provider, model] of [
  ['cloudflare-workers-ai', '@cf/openai/gpt-oss-20b'], ['openrouter', '~anthropic/claude-sonnet-latest']
]) {
  test(provider + ' qualified model IDs survive session inheritance, CLI and Web selection', async t => {
    isolated(t)
    const id = provider + '/' + model
    const session = { model: { current: () => ({ provider, model }) } }
    const llm = {
      listProviders: () => [{ id: provider }, { id: 'other' }],
      isModelInCatalog: async (p, m) => p === provider && m === model || p === 'other' && m === 'model~latest',
      resolveCallConfig: async () => {}
    }
    const select = () => resolveModel({ llm }, session, 'review', signal)
    const inherited = await select()
    assert.equal(inherited.resolvedModel, id)
    assert.equal(inherited.resolvedSource, 'session')
    assert.equal(inherited.fallback, false)
    configCommand(['set', review, id])
    assert.equal(configCommand(['get', review]).value, id)
    assert.equal((await select()).resolvedSource, 'global')
    configCommand(['set', review, 'other/model~latest'])
    assert.equal((await select()).resolvedModel, 'other/model~latest')
    const { revision } = await (await api()).json()
    assert.equal((await api({ revision, local: config(id) })).status, 200)
    const selected = await select()
    assert.equal(selected.resolvedSource, 'agent')
    assert.deepEqual(agentOptions(selected.resolvedModel), { provider, model })
  })
}

test('Web excludes ambiguous provider IDs and marks the catalog partial', async () => {
  let plugin, slot
  const window = { __ModuleLoader__: { load: entry => { plugin = entry.factory(() => ({})) } } }
  runInNewContext(readFileSync(new URL('../src/dsh/client.mjs', import.meta.url), 'utf8'), { window })
  const groups = [{ id: 'open', models: [{ id: 'org/model' }] }]
  plugin.apply({
    effect: fn => fn(), locale: { register() {} },
    slots: { inject: (_, fn) => fn(), register: value => { slot = value } },
    remote: { models: { catalog: async () => ({ ok: true, value: { groups, failures: [] } }) } }
  })
  const { catalog } = slot.inject()
  assert.equal((await catalog()).partial, false)
  groups.push({ id: 'open/org', models: [{ id: 'model' }] })
  const result = await catalog()
  assert.deepEqual(result.groups, [groups[0]])
  assert.equal(result.partial, true)
  assert.equal(routeId({ provider: 'open/org', model: 'model' }), undefined)
})

test('only confirmed misses fall through, including shared review roles and hot changes', async t => {
  isolated(t)
  const llm = {
    listProviders: () => [{ id: 'local' }, { id: 'global' }],
    isModelInCatalog: async (_, model) => model !== 'absent',
    resolveCallConfig: async () => {}
  }
  const select = () => resolveModel({ llm }, parent, 'design_review', signal)
  updateConfig(() => config('global/review'))
  updateConfig(() => config('local/review'), localConfigPath())
  assert.equal((await select()).resolvedSource, 'agent')
  updateConfig(() => config('local/absent'), localConfigPath())
  const lowered = await select()
  assert.equal(lowered.role, 'review')
  assert.equal(lowered.requestedModel, 'local/absent')
  assert.equal(lowered.resolvedModel, 'global/review')
  assert.equal(lowered.fallback, true)
  for (const code of ['UNKNOWN_MODEL', 'NO_ADAPTER', 'AUTH', 'RATE_LIMIT', 'NETWORK']) {
    llm.resolveCallConfig = async () => { throw Object.assign(Error(), { code }) }
    if (['UNKNOWN_MODEL', 'NO_ADAPTER'].includes(code)) assert.equal((await select()).resolvedSource, 'session')
    else await assert.rejects(select(), { code })
  }
  llm.isModelInCatalog = async () => { throw Error('offline') }
  await assert.rejects(select(), /offline/)
  llm.isModelInCatalog = () => new Promise(() => {})
  const controller = new AbortController()
  const pending = resolveModel({ llm }, parent, 'review', controller.signal)
  controller.abort()
  await assert.rejects(pending, { code: 'CANCELLED' })
  await assert.rejects(resolveModel({}, { model: { current: () => ({}) } }, 'review', signal), { code: 'MODEL_UNAVAILABLE' })
})
