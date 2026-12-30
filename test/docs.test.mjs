import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkDocs } from '../src/cli/docs.mjs'
import { structure } from '../src/cli/markdown.mjs'
import { checkBase, checkNotes } from '../scripts/check-repo-docs.mjs'
import { project } from './fixture.mjs'

const manual = '# Demo\n\n<a id="setup"></a>\n## Setup\n\n[Link](#setup)\n\n- Use ' + '\x60factory status\x60\n'
function manuals(t) {
  const x = project(t)
  mkdirSync(join(x.root, 'docs/guide'), { recursive: true })
  for (const name of ['README', 'docs/guide/README', 'docs/architecture', 'docs/operations', 'docs/quality-and-testing']) {
    for (const ext of ['.md', '.en.md']) x.write(name + ext, manual)
  }
  return x
}

test('manual check detects missing pairs, empty pages, broken fragments, paths and duplicate anchors', t => {
  const { root, write } = manuals(t)
  assert.deepEqual(checkDocs(root), { ok: true, pages: 10, issues: [] })
  write('docs/guide/README.md', ' ')
  write('docs/architecture.en.md', manual + '<a id="setup"></a>')
  write('README.md', manual + '[Wrong](docs/operations.md#missing)\n![gone](absent.png)')
  write('docs/new.md', manual)
  const result = checkDocs(root)
  assert.equal(result.ok, false)
  for (const target of ['guide/README.md', 'architecture.en.md', 'operations.md#missing', 'absent.png', 'docs/new.en.md']) {
    assert.ok(result.issues.some(issue => issue.includes(target)), target)
  }
})

test('manual check compares code, table dimensions, lists and linked resources across languages', t => {
  const { root, write } = manuals(t)
  const run = text => { write('README.en.md', text); return checkDocs(root).ok }
  assert.equal(run(manual.replace('Setup', 'Guide')), true)
  assert.equal(run(manual.replace('status', 'metrics')), false)
  assert.equal(run(manual.replace('- Use', '1. Use')), false)
  assert.equal(run(manual + '| A | B |\n|---|---|\n| a | b |\n'), false)
  assert.equal(run(manual + '\x60\x60\x60sh\nfactory history\n\x60\x60\x60\n'), false)
  assert.equal(run(manual + '[Other](docs/operations.en.md)'), false)
  const refs = structure('[External][doc]\n[doc]: https://example.invalid/reference', 'en')
  assert.equal(refs.urls.length, 2)
})

test('links and documents cannot escape the installation through symlinks', t => {
  const { root, write, temp } = manuals(t)
  const outside = join(temp, 'external.md')
  writeFileSync(outside, manual)
  rmSync(join(root, 'docs/guide/README.md'))
  symlinkSync(outside, join(root, 'docs/guide/README.md'))
  write('README.md', manual + '[External](../external.md)')
  const { issues } = checkDocs(root)
  assert.ok(issues.some(issue => issue.includes('docs/guide/README.md')))
  assert.ok(issues.some(issue => issue.includes('external.md')))
})

test('base checks require meaningful translation updates only for meaningful source edits', t => {
  const { root, write, git, commit } = manuals(t)
  commit()
  const base = git('rev-parse', 'HEAD')
  const whitespace = [manual + '\n', manual.replace('\n\n', '\n \n\n'), manual.replace('## Setup\n', '## Setup  \t\r\n')]
  for (const text of whitespace) {
    write('README.md', text)
    checkBase(root, base)
  }
  write('README.md', manual)
  write('README.en.md', manual + 'Corrected translation\n')
  checkBase(root, base)
  write('README.md', manual + '增加一个步骤\n')
  for (const text of [manual, ...whitespace]) {
    write('README.en.md', text)
    assert.throws(() => checkBase(root, base), /translation for README\.md/)
  }
  rmSync(join(root, 'README.en.md'))
  assert.throws(() => checkBase(root, base), /translation for README\.md/)
  write('README.en.md', manual + 'New step\n')
  checkBase(root, base)
})

test('translation updates must change more than spacing or line wrapping', t => {
  const { root, write, git, commit } = manuals(t)
  write('README.md', manual + '用户确认。\n')
  write('README.en.md', manual + 'The user confirms.\n')
  commit()
  const base = git('rev-parse', 'HEAD')
  write('README.md', manual + '操作员确认。\n')
  for (const subject of ['The  user', ' The user', 'The\nuser']) {
    write('README.en.md', manual + subject + ' confirms.\n')
    assert.throws(() => checkBase(root, base), /translation for README\.md/, subject)
  }
  write('README.en.md', manual + 'The operator confirms.\n')
  checkBase(root, base)
})

test('base checks require additions and deletions in both languages', t => {
  const { root, write, git, commit } = manuals(t)
  commit()
  const base = git('rev-parse', 'HEAD')
  write('docs/new.md', manual)
  git('add', 'docs/new.md')
  assert.throws(() => checkBase(root, base), /translation for docs\/new\.md/)
  write('docs/new.en.md', ' \t\n')
  git('add', 'docs/new.en.md')
  assert.throws(() => checkBase(root, base), /translation for docs\/new\.md/)
  write('docs/new.en.md', manual)
  checkBase(root, base)
  rmSync(join(root, 'docs/operations.md'))
  assert.throws(() => checkBase(root, base), /translation for docs\/operations\.md/)
  write('docs/operations.en.md', manual + 'Updated\n')
  assert.throws(() => checkBase(root, base), /translation for docs\/operations\.md/)
  rmSync(join(root, 'docs/operations.en.md'))
  checkBase(root, base)
})

test('repository checks validate note states and keep existing archives frozen', t => {
  const { root, write, git, commit } = manuals(t)
  for (const folder of ['implemented', 'proposed', 'rejected', 'archived']) {
    mkdirSync(join(root, '.agents/notes', folder), { recursive: true })
  }
  const note = '.agents/notes/implemented/decision'
  const archive = '.agents/notes/archived/frozen.md'
  write(note + '.md', '# 记录\n\n状态：implemented\n')
  write(note + '.en.md', '# Note\n\nStatus: implemented\n')
  write(archive, 'for reference\n')
  assert.equal(checkNotes(root), 1)
  commit()
  const base = git('rev-parse', 'HEAD')
  write('.agents/notes/archived/new.md', 'new archive\n')
  git('add', '.agents/notes/archived/new.md')
  checkBase(root, base)
  write(archive, 'altered\n')
  assert.throws(() => checkBase(root, base), /Frozen archive/)
  write(archive, 'for reference\n\n')
  assert.throws(() => checkBase(root, base), /Frozen archive/)
  rmSync(join(root, archive))
  assert.throws(() => checkBase(root, base), /Frozen archive/)
  write(note + '.en.md', '# Note\n\nStatus: proposed\n')
  assert.throws(() => checkNotes(root))
  assert.throws(() => checkBase(root, '--help'))
})
