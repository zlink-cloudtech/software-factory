// This package runs directly from ESM sources. Verify the actual publish list
// and import graph without producing a second, stale copy of the runtime.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with { type: 'json' }
import bundle from '../src/dsh/package.json' with { type: 'json' }
import { BUNDLE, PACKAGE, DSH_VERSION, PRESET, roles, outputs, roleFor } from '../src/contract.mjs'
import { apply } from '../src/dsh/plugin.mjs'
import '../src/cli/diagnostics.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const [tar] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts'],
  { cwd: root, encoding: 'utf8' }))
const files = new Set(tar.files.map(item => item.path))
for (const file of ['bin/factory.mjs', 'teams/factory.json', 'LICENSE', 'src/dsh/skills/factory-delivery/SKILL.md',
  'README.md', 'README.en.md', 'docs/architecture.drawio', 'docs/images/factory.svg',
  ...readdirSync(root + 'src', { recursive: true }).filter(p => /\.(mjs|yml|json)$/.test(p)).map(p => 'src/' + p)]) {
  assert.ok(files.has(file), 'Missing from tarball: ' + file)
}
for (const file of files) {
  assert.doesNotMatch(file, /^(?:\.|test\/|scripts\/|dist\/|docs\/AGENTS|skills\/|THIRD_PARTY\.md$)/)
}
assert.equal(pkg.name, PACKAGE)
assert.equal(pkg.version, bundle.version)
assert.equal(bundle.name, BUNDLE)
assert.equal(bundle.engines.dsh, DSH_VERSION)
assert.equal(bundle.main, './settings.mjs')
assert.equal(bundle.exports['./tools'], './plugin.mjs')
assert.equal(bundle.exports['./client'], './client.mjs')
assert.equal(typeof apply, 'function')
const patch = readFileSync(root + 'src/dsh/' + bundle.dsh.bundle.patch, 'utf8')
assert.equal((patch.match(/@deepseek-ai\/dsh-agent-preset'/g) ?? []).length, 1)
assert.ok(patch.includes('id: ' + PRESET + '\n') && patch.includes("name: '" + BUNDLE + "'"))
assert.ok(outputs.design_review)
assert.deepEqual(Object.keys(roles).sort(), [...new Set(Object.keys(outputs).map(roleFor))].sort())
for (const [role, { tools, task }] of Object.entries(roles)) {
  assert.ok(task.trim() && tools.includes('structured_output'))
  const allowed = ['read', 'factory_files', 'structured_output']
  if (role === 'build' || role === 'repair') allowed.push('write', 'edit')
  if (role === 'review' || role === 'repair') allowed.push('factory_diff')
  assert.deepEqual([...tools].sort(), allowed.sort())
}
console.log(pkg.name + '@' + pkg.version + ' · ' + files.size + ' files · one DSH Web preset')
