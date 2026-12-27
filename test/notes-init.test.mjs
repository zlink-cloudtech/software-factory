import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initNotes } from '../src/notes-init.mjs'

const STATES = ['proposed', 'implemented', 'rejected', 'archived']
const CATEGORIES = ['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing']

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'factory-notes-init-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const english = { primary: 'en', languages: ['en'] }
const bilingual = { primary: 'zh', languages: ['zh', 'en'] }
const englishBilingual = { primary: 'en', languages: ['en', 'zh'] }

test('fresh project gets the four states, each with six categories and .gitkeep', t => {
  const root = temp(t)
  const report = initNotes(root, english)
  const notes = join(root, '.agents/notes')
  for (const state of STATES) {
    for (const category of CATEGORIES) {
      const dir = join(notes, state, category)
      assert.ok(lstatSync(dir).isDirectory(), state + '/' + category)
      assert.deepEqual(readdirSync(dir), ['.gitkeep'])
    }
  }
  assert.deepEqual(report.unsupported, [])
  assert.equal(readdirSync(notes).filter(name => name.endsWith('.md')).sort().join(','),
    'AGENTS.md,README.md')
  assert.ok(report.created.includes('.agents/notes/README.md'))
  assert.ok(report.created.includes('.agents/notes/proposed/feature/.gitkeep'))
  assert.equal(report.created.filter(p => p.endsWith('.gitkeep')).length, 24)
  assert.equal(report.skipped.length, 0)
})

test('bilingual policy creates paired README and AGENTS in both languages with matching structure', t => {
  const root = temp(t)
  const report = initNotes(root, bilingual)
  const notes = join(root, '.agents/notes')
  for (const base of ['README', 'AGENTS']) {
    const zh = readFileSync(join(notes, base + '.md'), 'utf8')
    const en = readFileSync(join(notes, base + '.en.md'), 'utf8')
    assert.ok(zh.length && en.length)
    assert.equal(zh.split('\n').filter(l => l.startsWith('#')).length,
      en.split('\n').filter(l => l.startsWith('#')).length)
  }
  for (const state of STATES) {
    const zh = readFileSync(join(notes, state, 'AGENTS.md'), 'utf8')
    const en = readFileSync(join(notes, state, 'AGENTS.en.md'), 'utf8')
    assert.notEqual(zh, en)
    assert.equal(zh.numberOfLines ?? 0, 0)
    assert.ok(zh.includes('规则') && en.includes('rules'))
  }
  for (const p of ['README.md', 'README.en.md', 'AGENTS.md', 'AGENTS.en.md',
    'proposed/AGENTS.md', 'proposed/AGENTS.en.md', 'archived/AGENTS.md', 'archived/AGENTS.en.md']) {
    assert.ok(report.created.includes('.agents/notes/' + p), p)
  }
})

test('state guides differ from each other and explain admission, maintenance, transition and freezing', t => {
  const root = temp(t)
  initNotes(root, bilingual)
  const read = state => readFileSync(join(root, '.agents/notes', state, 'AGENTS.md'), 'utf8')
  const texts = STATES.map(read)
  assert.equal(new Set(texts).size, STATES.length)
  for (const state of ['proposed', 'implemented', 'rejected']) {
    const text = read(state)
    for (const word of ['准入', '维护', '流转']) assert.ok(text.includes(word), state + ' ' + word)
  }
  assert.match(read('archived'), /冻结/)
  assert.match(readFileSync(join(root, '.agents/notes/archived/AGENTS.en.md'), 'utf8'), /frozen/i)
})

test('README documents path, categories, template, status, date, replacement and convergence', t => {
  const root = temp(t)
  initNotes(root, bilingual)
  const zh = readFileSync(join(root, '.agents/notes/README.md'), 'utf8')
  for (const word of ['proposed', 'implemented', 'rejected', 'archived', 'feature', 'bug-fix',
    'simplification', 'architecture', 'process', 'testing', '状态', 'yyyy-mm-dd', '替代', '收敛', '隐私']) {
    assert.ok(zh.includes(word), word)
  }
  const en = readFileSync(join(root, '.agents/notes/README.en.md'), 'utf8')
  for (const word of ['proposed', 'implemented', 'rejected', 'archived', 'Status', 'yyyy-mm-dd',
    'Replacement', 'Convergence', 'Privacy']) {
    assert.ok(en.includes(word), word)
  }
})

function collectLinks(notes) {
  const files = []
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name))
      else if (entry.name.endsWith('.md')) files.push(join(dir, entry.name))
    }
  }
  walk(notes)
  return files
}

test('all relative links and four-state entries resolve for every template language combination', t => {
  const policies = [
    { primary: 'en', languages: ['en'] },
    { primary: 'zh', languages: ['zh'] },
    { primary: 'en', languages: ['en', 'zh'] },
    { primary: 'zh', languages: ['zh', 'en'] }
  ]
  for (const policy of policies) {
    const root = temp(t)
    initNotes(root, policy)
    const notes = join(root, '.agents/notes')
    const files = collectLinks(notes)
    let links = 0
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
        links++
        const target = match[1]
        assert.ok(target.startsWith('.') || !target.includes('://'), target)
        const resolved = join(file, '..', target.split('#')[0])
        assert.ok(existsSync(resolved), JSON.stringify(policy) + ' ' + file + ' -> ' + target)
        assert.ok(resolved.startsWith(notes), file + ' -> ' + target)
      }
    }
    assert.ok(links > 10, JSON.stringify(policy))
    // The README entry links all four state guides.
    const readme = join(notes, policy.primary === 'zh' ? 'README.md' : 'README.md')
    const readmeText = readFileSync(readme, 'utf8')
    for (const state of STATES) {
      const target = policy.primary === 'en' ? state + '/AGENTS.md' : state + '/AGENTS.md'
      assert.ok(readmeText.includes('(' + target + ')'), JSON.stringify(policy) + ' ' + state + ' entry in ' + readme)
    }
    if (policy.languages.includes('zh') && policy.primary === 'en') {
      const zhReadme = readFileSync(join(notes, 'README.zh.md'), 'utf8')
      for (const state of STATES) assert.ok(zhReadme.includes('(' + state + '/AGENTS.zh.md)'), state + ' zh entry')
    }
  }
})

test('policy with unsupported language creates a neutral layout and reports the language', t => {
  const root = temp(t)
  const report = initNotes(root, { primary: 'en', languages: ['en', 'ja'] })
  assert.deepEqual(report.unsupported, ['ja'])
  const notes = join(root, '.agents/notes')
  assert.ok(existsSync(join(notes, 'README.md')))
  assert.ok(existsSync(join(notes, 'AGENTS.md')))
  assert.equal(existsSync(join(notes, 'README.ja.md')), false)
  assert.equal(existsSync(join(notes, 'proposed/AGENTS.ja.md')), false)
  assert.equal(report.created.some(p => p.includes('ja')), false)
  for (const state of STATES) assert.ok(existsSync(join(notes, state, 'feature')))

  const primaryUnsupported = temp(t)
  const r2 = initNotes(primaryUnsupported, { primary: 'fr', languages: ['fr'] })
  assert.deepEqual(r2.unsupported, ['fr'])
  assert.equal(existsSync(join(primaryUnsupported, '.agents/notes/README.md')), false)
  assert.ok(existsSync(join(primaryUnsupported, '.agents/notes/proposed/feature/.gitkeep')))
})

test('dryRun creates nothing and reports the same created list as the real run', t => {
  const root = temp(t)
  const dry = initNotes(root, bilingual, { dryRun: true })
  assert.equal(existsSync(join(root, '.agents')), false)
  const real = initNotes(root, bilingual)
  assert.deepEqual(dry.created, real.created)
  assert.deepEqual(dry.skipped, [])
  assert.deepEqual(dry.unsupported, [])
})

test('existing user files are preserved untouched and reported as skipped', t => {
  const root = temp(t)
  const notes = join(root, '.agents/notes')
  mkdirSync(notes, { recursive: true })
  writeFileSync(join(notes, 'README.md'), '# My notes\n')
  writeFileSync(join(notes, 'custom.md'), 'keep me\n')
  const report = initNotes(root, english)
  assert.equal(readFileSync(join(notes, 'README.md'), 'utf8'), '# My notes\n')
  assert.equal(readFileSync(join(notes, 'custom.md'), 'utf8'), 'keep me\n')
  assert.ok(report.skipped.includes('.agents/notes/README.md'))
  assert.equal(report.created.includes('.agents/notes/README.md'), false)
  // Missing companions are still created.
  assert.ok(report.created.includes('.agents/notes/AGENTS.md'))
})

test('re-running is idempotent: nothing new is created or rewritten', t => {
  const root = temp(t)
  initNotes(root, bilingual)
  const before = readFileSync(join(root, '.agents/notes/README.md'), 'utf8')
  const again = initNotes(root, bilingual)
  assert.deepEqual(again.created, [])
  assert.ok(again.skipped.includes('.agents/notes/README.md'))
  assert.equal(readFileSync(join(root, '.agents/notes/README.md'), 'utf8'), before)
})

test('switching policy adds the missing language without touching existing files', t => {
  const root = temp(t)
  initNotes(root, english)
  const original = readFileSync(join(root, '.agents/notes/README.md'), 'utf8')
  const switched = initNotes(root, englishBilingual)
  assert.equal(readFileSync(join(root, '.agents/notes/README.md'), 'utf8'), original)
  for (const p of ['README.zh.md', 'AGENTS.zh.md', 'proposed/AGENTS.zh.md', 'archived/AGENTS.zh.md']) {
    assert.ok(switched.created.includes('.agents/notes/' + p), p)
    assert.ok(existsSync(join(root, '.agents/notes', p)), p)
  }
  assert.deepEqual(switched.skipped.filter(p => p.endsWith('.md')).length, 6)
})

test('symlinked directories and parent paths are rejected before any write', t => {
  const outside = temp(t)
  for (const setup of [
    root => symlinkSync(outside, join(root, '.agents')),
    root => { mkdirSync(join(root, '.agents')); symlinkSync(outside, join(root, '.agents/notes')) },
    root => { mkdirSync(join(root, '.agents/notes'), { recursive: true }); symlinkSync(outside, join(root, '.agents/notes/proposed')) },
    root => { mkdirSync(join(root, '.agents/notes/proposed'), { recursive: true }); symlinkSync(outside, join(root, '.agents/notes/proposed/feature')) }
  ]) {
    const root = temp(t)
    setup(root)
    assert.throws(() => initNotes(root, english), /符号链接/)
    assert.deepEqual(readdirSync(outside), [])
  }
  // A symlinked target file is also refused, and nothing half-written exists.
  const root = temp(t)
  mkdirSync(join(root, '.agents/notes'), { recursive: true })
  symlinkSync(join(outside, 'README-link.md'), join(root, '.agents/notes/README.md'))
  assert.throws(() => initNotes(root, english), /符号链接/)
  assert.equal(existsSync(join(root, '.agents/notes/proposed')), false)
  assert.equal(existsSync(join(outside, 'README-link.md')), false)
})

test('a conflicting file where a directory is expected is rejected before any write', t => {
  const root = temp(t)
  mkdirSync(join(root, '.agents'), { recursive: true })
  writeFileSync(join(root, '.agents/notes'), 'not a directory')
  assert.throws(() => initNotes(root, english), /不是目录/)
  assert.equal(readFileSync(join(root, '.agents/notes'), 'utf8'), 'not a directory')
})

test('invalid policy is rejected instead of guessing', t => {
  const root = temp(t)
  for (const policy of [null, undefined, 'en', [], {}, { primary: 'en' },
    { languages: ['en'], primary: 'zh' }, { primary: '', languages: [''] },
    { primary: 'en', languages: [] }, { primary: 'en', languages: ['en', 'en'] }]) {
    assert.throws(() => initNotes(root, policy), /policy/, JSON.stringify(policy))
  }
  assert.equal(existsSync(join(root, '.agents')), false)
})

test('existing category .gitkeep is skipped and created files use exclusive writes', t => {
  const root = temp(t)
  const keep = join(root, '.agents/notes/proposed/feature/.gitkeep')
  mkdirSync(join(root, '.agents/notes/proposed/feature'), { recursive: true })
  writeFileSync(keep, 'mine')
  const report = initNotes(root, english)
  assert.ok(report.skipped.includes('.agents/notes/proposed/feature/.gitkeep'))
  assert.ok(!report.created.includes('.agents/notes/proposed/feature/.gitkeep'))
  assert.equal(readFileSync(keep, 'utf8'), 'mine')
  assert.ok(report.created.includes('.agents/notes/proposed/bug-fix/.gitkeep'))
})
