import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, linkSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { limits } from '../src/contract.mjs'
import { digest } from '../src/identity.mjs'
import { workspaceAt } from '../src/local/workspace.mjs'
import { project } from './fixture.mjs'

const signal = new AbortController().signal
const unsafe = { code: 'UNSAFE_PATH' }
const mismatch = { code: 'WRITE_MISMATCH' }

async function patchFor(view, path) {
  let offset = 0
  let text = ''
  do {
    const page = await view.diff({ path, offset }, signal)
    assert.equal(page.path, path)
    assert.equal(page.offset, offset)
    assert.ok(page.text.length > 0)
    assert.ok(page.text.isWellFormed())
    if (page.next !== null) assert.equal(page.next, offset + limits.diffPage)
    text += page.text
    offset = page.next
  } while (offset !== null)
  return text
}

test('text patches span all pages even for paths marked binary, including new files', async t => {
  const { root, write, commit } = project(t)
  write('.gitattributes', '*.js -diff\n')
  commit()
  const addition = 'module.exports = (a, b) => a + b\n' + '// 数据\n'.repeat(5000) + '// complete\n'
  write('sum.js', addition)
  write('new file.js', addition)
  write('empty.js', '')
  const workspace = workspaceAt(root)
  const snapshot = await workspace.snapshot(signal)
  assert.equal(snapshot.fingerprint, digest(JSON.stringify([snapshot.baseline, snapshot.files])))
  const view = workspace.view(snapshot)
  for (const path of ['sum.js', 'new file.js']) {
    const patch = await patchFor(view, path)
    assert.ok(patch.length > 2 * limits.diffPage)
    assert.doesNotMatch(patch, /Binary files/)
    assert.match(patch, /^@@ /m)
    if (path === 'sum.js') assert.match(patch, /^-module.exports = \(a, b\) => a - b$/m)
    else assert.match(patch, /^--- \/dev\/null$/m)
    assert.equal(patch.split('\n').filter(line => /^\+[^+]/.test(line)).map(line => line.slice(1) + '\n').join(''), addition)
  }
  assert.match(await patchFor(view, 'empty.js'), /new file mode/)
  await assert.rejects(view.diff({ path: 'sum.js', offset: 1 }, signal), { code: 'INVALID_INPUT' })
  await assert.rejects(view.diff({ path: 'sum.test.js' }, signal), unsafe)
  write('sum.js', 'drift\n')
  await assert.rejects(view.diff({ path: 'sum.js' }, signal), { code: 'DRIFT' })
})

test('review sees raw UTF-8, CRLF and ident text even with built-in Git conversion rules', async t => {
  const { root, write, commit } = project(t)
  write('.gitattributes', '*.js working-tree-encoding=ISO-8859-1 ident text\n')
  commit()
  const data = '中文\r\n$Id: literal $\r\n' + '🧩'.repeat(limits.diffPage) + '\r\n'
  write('sum.js', data)
  write('new.js', data)
  const workspace = workspaceAt(root)
  const view = workspace.view(await workspace.snapshot(signal))
  for (const path of ['sum.js', 'new.js']) {
    const patch = await patchFor(view, path)
    assert.ok(patch.endsWith('+' + data.slice(0, -1).replaceAll('\n', '\n+') + '\n'))
  }
})

test('neither status nor diff invokes configured external drivers or filters', async t => {
  const { root, write, commit, git } = project(t)
  write('.gitattributes', '*.js diff=probe filter=probe\n')
  commit()
  for (const key of ['diff.external', 'diff.probe.command', 'diff.probe.textconv', 'filter.probe.clean', 'filter.probe.process']) {
    git('config', key, 'touch driver-ran && exit 1')
  }
  git('config', 'filter.probe.required', 'true')
  write('sum.js', 'actual change\n')
  write('new.js', 'actual change\n')
  const workspace = workspaceAt(root)
  const view = workspace.view(await workspace.snapshot(signal))
  for (const path of ['sum.js', 'new.js']) assert.match(await patchFor(view, path), /^\+actual change$/m)
  assert.ok(!existsSync(join(root, 'driver-ran')))
})

test('pathspec characters are literal and a new dash is a file, never stdin', async t => {
  const { root, write, commit } = project(t)
  const path = '[s]um.js'
  write(path, 'before\n')
  commit()
  write(path, 'literal\n')
  write('sum.js', 'different file\n')
  write('-', 'dash\n')
  const workspace = workspaceAt(root)
  const view = workspace.view(await workspace.snapshot(signal))
  const patch = await patchFor(view, path)
  assert.match(patch, /^\+literal$/m)
  assert.doesNotMatch(patch, /different file/)
  assert.match(await patchFor(view, '-'), /^\+dash$/m)
  await assert.rejects(view.diff({ path: ':(glob)*' }, signal), unsafe)
})

test('a replacement cannot expose a binary or malformed UTF-8 baseline in a text patch', async t => {
  const { root, write, commit } = project(t)
  const workspace = workspaceAt(root)
  for (const bytes of [Buffer.from('prefix\0suffix'), Buffer.from([0xff, 0xfe])]) {
    write('sum.js', bytes)
    commit()
    const view = workspace.view(await workspace.snapshot(signal))
    assert.throws(() => view.allow('sum.js', true), unsafe)
    write('sum.js', 'now text\n')
    await assert.rejects(workspace.snapshot(signal), unsafe)
  }
})

test('private path components, links and inaccessible files stay out of listings and guards', async t => {
  const { root, write, commit } = project(t)
  const hidden = ['.env', 'secret.json', 'id_ed25519', 'cert.pem']
  for (const dir of ['secrets', 'credentials', 'passwords', 'src/Secret', 'src/Passwords.dev', 'src/vendor']) {
    mkdirSync(join(root, dir), { recursive: true })
    hidden.push(dir + '/config.json')
  }
  for (const path of hidden) write(path, 'fixture')
  symlinkSync('sum.js', join(root, 'alias.js'))
  symlinkSync('src', join(root, 'alias-dir'))
  linkSync(join(root, 'sum.test.js'), join(root, 'hard.js'))
  write('large.txt', 'a'.repeat(limits.fileBytes + 1))
  commit()
  const workspace = workspaceAt(root)
  const view = workspace.view(await workspace.snapshot(signal))
  assert.deepEqual(view.list({}), { paths: ['package.json', 'sum.js'], next: null })
  for (const path of [...hidden, 'alias.js', 'alias-dir/new.js', 'hard.js', 'sum.test.js', 'large.txt',
    'secrets/new.json', 'scratch/new.js', '../outside', '/tmp/file', 'foo//bar', 'a\\b', 'a\nb', ':!sum.js']) {
    assert.throws(() => view.allow(path), unsafe, path)
    assert.throws(() => view.allow(path, true), unsafe, path)
  }
  assert.equal(view.allow('package.json'), true)
  for (const path of ['package.json', 'AGENTS.md', 'scripts/check', 'nested/package-lock.json']) {
    assert.throws(() => view.allow(path, true), unsafe)
  }
  write('secrets/config.json', 'new text')
  await assert.rejects(workspace.snapshot(signal), unsafe)
})

test('DSH home expansion and local instruction overlays cannot bypass the guard', async t => {
  const { root, write, commit } = project(t)
  mkdirSync(join(root, '~'))
  mkdirSync(join(root, 'src', '~'), { recursive: true })
  write('~/file.txt', 'literal project path')
  write('src/~/file.txt', 'not a prefix')
  write('~name', 'not a prefix')
  write('src/CLAUDE.local.md', 'instructions')
  commit()
  const workspace = workspaceAt(root)
  const view = workspace.view(await workspace.snapshot(signal))
  assert.deepEqual(view.list({ filter: '~' }).paths, ['src/~/file.txt', '~name'])
  for (const path of ['~', '~/file.txt', '~/new.txt', '~\\file.txt']) {
    assert.throws(() => view.allow(path), unsafe)
    assert.throws(() => view.allow(path, true), unsafe)
  }
  assert.equal(view.allow('src/CLAUDE.local.md'), true)
  for (const path of ['CLAUDE.local.md', 'src/CLAUDE.local.md', 'src/lib/claude.LOCAL.MD', 'lib/AGENTS.local.md']) {
    assert.throws(() => view.allow(path, true), unsafe)
  }
  write('src/CLAUDE.local.md', 'changed')
  await assert.rejects(workspace.snapshot(signal), unsafe)
})

test('staged, assume-unchanged and skip-worktree entries cannot be a baseline', async t => {
  const { root, git, write } = project(t)
  const workspace = workspaceAt(root)
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    git('update-index', '--' + flag, 'sum.js')
    await assert.rejects(workspace.snapshot(signal), { code: 'DIRTY' })
    git('update-index', '--no-' + flag, 'sum.js')
  }
  write('sum.js', 'changed\n')
  const dirty = await workspace.snapshot(signal)
  assert.throws(() => workspace.start(dirty), { code: 'DIRTY' })
  git('add', 'sum.js')
  await assert.rejects(workspace.snapshot(signal), { code: 'DIRTY' })
})

test('record requires a prior guard, the exact native path and matching bytes', async t => {
  const { root, temp, write } = project(t)
  const alias = join(temp, 'project-alias')
  symlinkSync(root, alias)
  const workspace = workspaceAt(alias)
  assert.equal(workspace.root, root)
  const view = workspace.view(await workspace.snapshot(signal))
  const path = 'sum.js'
  const result = { path: join(root, path), after: 'new text\n', operation: 'edit' }
  assert.throws(() => view.record(path, result), mismatch)
  view.allow(path, true)
  write(path, result.after)
  assert.throws(() => view.record(path, { ...result, path: join(root, 'other.js') }), mismatch)
  const after = await workspace.snapshot(signal)
  assert.throws(() => view.reconcile(after), mismatch)
  view.record(path, { ...result, path: join(alias, path) })
  view.reconcile(after)
  write(path, 'external change\n')
  const changed = await workspace.snapshot(signal)
  assert.throws(() => view.reconcile(changed), mismatch)
})

test('chmod between the stage snapshot and the first write guard cannot enter a candidate', async t => {
  const { root, write, git, commit } = project(t)
  chmodSync(join(root, 'sum.test.js'), 0o755)
  commit()
  git('config', 'core.filemode', 'false')
  write('added.js', 'previous candidate\n')
  const workspace = workspaceAt(root)
  for (const path of ['sum.js', 'sum.test.js', 'added.js']) {
    const view = workspace.view(await workspace.snapshot(signal))
    const file = join(root, path)
    chmodSync(file, path === 'sum.test.js' ? 0o644 : 0o755)
    view.allow(path, true)
    write(path, 'edit\n')
    view.record(path, { path: file, after: 'edit\n' })
    const changed = await workspace.snapshot(signal)
    assert.throws(() => view.reconcile(changed), mismatch, path)
  }
})

test('a changed executable loses its Git mode when only the owner execute bit is cleared', async t => {
  const { root, write, git, commit } = project(t)
  const path = 'sum.js'
  const file = join(root, path)
  chmodSync(file, 0o755)
  commit()
  write(path, 'previous candidate\n')
  const workspace = workspaceAt(root)
  const before = await workspace.snapshot(signal)
  const view = workspace.view(before)
  assert.equal(before.files[0].executable, true)
  await patchFor(view, path)
  chmodSync(file, 0o655)
  assert.match(git('diff', '--summary'), /mode change 100755 => 100644/)
  const changed = await workspace.snapshot(signal)
  assert.equal(changed.files[0].digest, before.files[0].digest)
  assert.equal(changed.files[0].executable, false)
  assert.notEqual(changed.fingerprint, before.fingerprint)
  await assert.rejects(view.diff({ path }, signal), { code: 'DRIFT' })
  assert.throws(() => view.reconcile(changed), mismatch)
  view.allow(path, true)
  write(path, 'repair\n')
  view.record(path, { path: file, after: 'repair\n' })
  const repaired = await workspace.snapshot(signal)
  assert.throws(() => view.reconcile(repaired), mismatch)
})

test('native writes cannot change group or other execute bits, including on new files', async t => {
  const { root, write } = project(t)
  const workspace = workspaceAt(root)
  for (const [path, mode] of [['sum.js', 0o654], ['new.js', 0o645]]) {
    const view = workspace.view(await workspace.snapshot(signal))
    const file = join(root, path)
    view.allow(path, true)
    write(path, 'edit\n')
    chmodSync(file, mode)
    view.record(path, { path: file, after: 'edit\n' })
    const changed = await workspace.snapshot(signal)
    assert.throws(() => view.reconcile(changed), mismatch, path)
  }
})

test('repair retains the executable bit of existing candidate files', async t => {
  const { root, write } = project(t)
  const workspace = workspaceAt(root)
  const paths = ['sum.js', 'sum.test.js', 'added.js']
  for (const path of paths) {
    write(path, 'previous candidate\n')
    chmodSync(join(root, path), path === 'sum.test.js' ? 0o655 : 0o755)
  }
  const view = workspace.view(await workspace.snapshot(signal))
  for (const path of paths) {
    await patchFor(view, path)
    view.allow(path, true)
    write(path, 'fixed\n')
    view.record(path, { path: join(root, path), after: 'fixed\n' })
  }
  view.reconcile(await workspace.snapshot(signal))
})

test('a native edit cannot authorize chmod on tracked or new files, even after another guard', async t => {
  const { root, write, git, commit } = project(t)
  chmodSync(join(root, 'sum.test.js'), 0o755)
  commit()
  git('config', 'core.filemode', 'false')
  const workspace = workspaceAt(root)
  const before = await workspace.snapshot(signal)
  for (const path of ['sum.js', 'sum.test.js', 'new.js']) {
    const executable = path === 'sum.test.js'
    const file = join(root, path)
    const view = workspace.view(before)
    view.allow(path, true)
    write(path, 'edit\n')
    view.record(path, { path: file, after: 'edit\n' })
    view.reconcile(await workspace.snapshot(signal))
    chmodSync(file, executable ? 0o644 : 0o755)
    view.allow(path, true)
    const changed = await workspace.snapshot(signal)
    assert.throws(() => view.reconcile(changed), mismatch)
    if (path !== 'new.js') {
      chmodSync(file, executable ? 0o755 : 0o644)
      write(path, git('show', 'HEAD:' + path) + '\n')
    }
  }
})
