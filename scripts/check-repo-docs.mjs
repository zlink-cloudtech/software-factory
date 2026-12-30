// Repository maintenance rules stay out of the installed DSH plugin and CLI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { structure } from '../src/cli/markdown.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const arch = '.agents/skills/architecture-design/scripts/archcheck.mjs'
const manuals = ['docs/architecture.md', 'docs/architecture.en.md']

function architecture(...args) {
  execFileSync(process.execPath, [arch, ...args], { cwd: root, stdio: 'inherit' })
}

export function checkNotes(dir) {
  const notes = '.agents/notes'
  const pairs = new Set()
  for (const status of ['implemented', 'proposed', 'rejected']) {
    const base = resolve(dir, notes, status)
    for (const name of readdirSync(base, { recursive: true })) {
      if (!name.endsWith('.md') || /^AGENTS(\.en)?\.md$/.test(name)) continue
      const file = resolve(base, name)
      assert.ok(lstatSync(file).isFile(), name)
      const text = readFileSync(file, 'utf8')
      assert.match(text, new RegExp('^(?:状态：|Status: )' + status + '(?:$|[ （])', 'm'), file)
      for (const [, href] of text.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
        if (/^https?:\/\//.test(href)) continue
        assert.ok(existsSync(resolve(dirname(file), href)), name + ' → ' + href)
      }
      pairs.add(file.replace(/(?:\.en)?\.md$/, ''))
    }
  }
  for (const file of pairs) {
    assert.deepEqual(structure(readFileSync(file + '.en.md', 'utf8'), 'en'),
      structure(readFileSync(file + '.md', 'utf8'), 'zh'), file + ' translation')
  }
  return pairs.size
}

export function checkBase(dir, base) {
  if (!base || /^0+$/.test(base)) return
  assert.match(base, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trimEnd()
  assert.equal(git('rev-parse', '--verify', base + '^{commit}'), base)
  const fields = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status', '-z',
    base, '--', 'README.md', 'README.en.md', 'docs', '.agents/notes').split('\0')
  const changed = new Map()
  for (let i = 0; i + 1 < fields.length; i += 2) changed.set(fields[i + 1], fields[i])

  const sourceText = text => text.split('\n').map(line => line.trimEnd()).filter(Boolean).join('\n')
  // Ignore whitespace-only translation edits. Reviewers still need to check the meaning.
  const translationText = text => text.replace(/\s+/g, '')
  function edited(path, normalize) {
    const status = changed.get(path)
    if (!status || status === 'D') return false
    const file = resolve(dir, path)
    assert.ok(lstatSync(file).isFile(), path)
    const previous = status === 'A' ? '' : git('cat-file', 'blob', base + ':' + path)
    return normalize(readFileSync(file, 'utf8')) !== normalize(previous)
  }

  for (const [path, status] of changed) {
    if (path.startsWith('.agents/notes/archived/')) {
      assert.equal(status, 'A', 'Frozen archive changed: ' + path)
    }
    if (!/^(?:README\.md$|docs\/|\.agents\/notes\/(?:implemented|proposed|rejected)\/)/.test(path) ||
        !path.endsWith('.md') || path.endsWith('.en.md') || path.endsWith('/AGENTS.md')) continue
    const translation = path.slice(0, -3) + '.en.md'
    const message = 'Update the translation for ' + path
    if (status === 'D') assert.equal(changed.get(translation), 'D', message)
    else if (edited(path, sourceText)) assert.ok(edited(translation, translationText), message)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  architecture('doc', '--level', 'L2', '--strict', ...manuals)
  for (const doc of manuals) architecture('drawio', 'docs/architecture.drawio', '--doc', doc)
  const pairs = checkNotes(root)
  checkBase(root, process.env.DOCS_BASE)
  console.log('Verified ' + pairs + ' decision note pairs and architecture references.')
}
