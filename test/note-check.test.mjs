import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { archiveNoteText, checkNoteLinks, checkNotes, noteCategories, validNoteDate } from '../src/note-check.mjs'

const notes = '.agents/notes/'
const stem = 'process/2026-02-28-simplify'
const pathOf = (state,language='') => notes + state + '/' + stem + language + '.md'
const implemented = pathOf('implemented'), archived = pathOf('archived')
const policy = {primary:'zh',languages:['zh','en']}
const stamp = '2026-03-01'
const en = `# Note: Simplify

Status: implemented

## Problem
Too many steps.

## Decision
One step.

## Alternatives
Two steps cost more.

## Impact and verification
Run tests.
`
const zh = `# 笔记：简化

状态：implemented

## 问题
步骤太多。

## 决策
只用一步。

## 备选方案
两步需要更多时间。

## 影响与验证
运行测试。
`
const proposed = en.replace('implemented','proposed').replace('Decision','Proposal')
  .replace('Impact and verification','Acceptance criteria and risks')
const rejected = proposed.replace('proposed','rejected — too costly')

function project(t) {
  const dir = mkdtempSync(join(tmpdir(),'factory-notes-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'project')
  mkdirSync(root)
  const file = path => join(root,path)
  function put(path,text) {
    mkdirSync(dirname(file(path)),{recursive:true})
    writeFileSync(file(path),text)
  }
  const remove = path => rmSync(file(path),{recursive:true,force:true})
  function git(...args) {
    return execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  }
  function commit() {
    git('init','-q')
    git('config','core.autocrlf','false')
    git('add','.')
    git('-c','user.name=Factory','-c','user.email=factory@example.invalid','-c','commit.gpgsign=false',
      'commit','-qm','fixture')
    return git('rev-parse','HEAD')
  }
  const run = (base,languages) => checkNotes(root,languages,{base})
  return {root,file,put,remove,commit,run}
}
const messages = result => result.issues.map(item => item.message).join('\n')

test('empty project and non-decision files need no migration, including evidence with arbitrary content', t => {
  const {run,put} = project(t)
  const empty = {ok:true,files:0,issues:[]}
  assert.deepEqual(run(),empty)
  for (const path of ['README.md','AGENTS.md','AGENTS.fr.md','implemented/AGENTS.md','archived/AGENTS.md',
    'implemented/process/.gitkeep','acceptance/thing.md','factory/nested/test.md','archive-lock.json'])
    put(notes + path,'not a note')
  assert.deepEqual(run(),empty)
  for (const kind of noteCategories) put(notes + 'implemented/' + kind + '/2024-02-29-' + kind + '.md',en)
  assert.deepEqual(run(),{ok:true,files:6,issues:[]})
})

test('state, category, layout and filename rules are closed, including empty directories', t => {
  const {file,put,run} = project(t)
  const bad = ['other','implemented/note','archived/feature/nested','proposed/testing/2026-02-29-topic.md',
    'rejected/process/2025-11-31-topic.md','implemented/process/2026-01-01-.md','INDEX.md',
    'proposed/2026-01-01-direct.md','implemented/process/2026-01-01-x.ZH.md','implemented/process/thing.txt','implemented/process/9999-01-01-tomorrow.md']
  for (const path of bad.slice(0,3)) mkdirSync(file(notes+path),{recursive:true})
  for (const path of bad.slice(3)) put(notes + path,en)
  assert.deepEqual(new Set(run().issues.map(i => i.path)),new Set(bad.map(path => notes + path)))
  assert.equal(validNoteDate('0000-02-29'),false)
  assert.ok(validNoteDate('2024-02-29'))
})

test('status, headings, explanatory bodies and rejection reason are mandatory outside code and comments', t => {
  const {put,remove,run} = project(t)
  for (const invalid of [
    en.replace('Note: ',''), en.replace('Simplify','<!-- empty -->'), en.replace('\n\nStatus','\nStatus'),
    en.replace('implemented','proposed'),en + '状态：implemented\n',en + 'Archived: 2026-03-01\n',
    en.replace('Problem','Issue'),en.replace('Alternatives','Decision').replace('Decision','Alternatives'),en.replace('Decision','Proposal'),en + '## Migration plan\nLater',
    en.replace('## Alternatives','~~~\n## Alternatives\n~~~'),
    en.replace('Two steps cost more.','<!-- placeholder -->'), en.replace('Run tests.',''),
    en + '## Impact and verification\nMore', en + '\0', Buffer.from([0xff])
  ]) {
    put(implemented,invalid)
    assert.equal(run().ok,false,invalid.toString())
  }
  put(implemented,en + '~~~md\nStatus: proposed\n## Proposal\n~~~\n<!-- Status: proposed -->')
  assert.ok(run().ok)
  remove(implemented)
  put(pathOf('rejected'),rejected.replace(' — too costly',''))
  assert.equal(run().ok,false)
  put(pathOf('rejected'),rejected)
  assert.ok(run().ok)
  remove(pathOf('rejected'))
  put(pathOf('proposed'),proposed.replace('Acceptance criteria and risks','Acceptance criteria'))
  assert.equal(run().ok,false)
  put(pathOf('proposed'),proposed.replace(' and risks','') + '## Risks\nTime.')
  assert.ok(run().ok)
})

test('one topic has one lifecycle, with no primary suffix or stale structural translations', t => {
  const {put,remove,run,commit} = project(t)
  put(implemented,zh)
  assert.match(messages(run(undefined,policy)),/缺少译本/)
  put(pathOf('implemented','.en'),en)
  const base = commit()
  assert.deepEqual(run(base,policy),{ok:true,files:2,issues:[]})
  put(implemented,zh.replace('只用一步','只用两步'))
  put(pathOf('implemented','.en'),en+'\n')
  assert.match(messages(run(base,policy)),/同步/)
  put(pathOf('implemented','.en'),en+'### Extra')
  assert.match(messages(run(base,policy)),/标题层级/)
  put(pathOf('implemented','.en'),en.replace('One step','Two steps'))
  assert.ok(run(base,policy).ok)
  put(pathOf('proposed'),proposed)
  assert.match(messages(run(base,policy)),/同一主题/)
  remove(pathOf('proposed'))
  put(pathOf('implemented','.zh'),zh)
  assert.match(messages(run(base,policy)),/主文不使用语言后缀/)
  remove(pathOf('implemented','.zh'))
  remove(implemented)
  assert.match(messages(run(base,policy)),/缺少主文/)
})

test('proposal may be implemented or rejected under its original identity, with no later downgrade', t => {
  const {put,remove,run,commit} = project(t)
  put(pathOf('proposed'),proposed)
  const base = commit()
  remove(pathOf('proposed'))
  put(pathOf('rejected'),rejected)
  assert.ok(run(base).ok)
  remove(pathOf('rejected'))
  put(implemented,en)
  assert.ok(run(base).ok)
  remove(implemented)
  put(implemented.replace('02-28','03-01'),en)
  assert.match(messages(run(base)),/原名/)
  remove(implemented.replace('02-28','03-01'))
  put(implemented,en)
  const shipped = commit()
  remove(implemented)
  put(pathOf('proposed'),proposed)
  assert.match(messages(run(shipped)),/proposed/)
})

test('active links to retired notes fail for Markdown, reference and HTML forms, unlike archived outbound links', t => {
  const {root,put,run,remove} = project(t)
  put(implemented,en)
  put('README.md','[live](' + implemented + ')')
  assert.equal(checkNoteLinks(root,[implemented])[0].path,'README.md')
  remove(implemented)
  put(archived,archiveNoteText(en + '[bad](../../../../../../outside.md)',stamp))
  assert.match(messages(run()),/不存在/)
  put('README.md','[frozen](' + archived.replace('archived','%61rchived') + '#problem)')
  put('AGENTS.md','[ref]: ' + archived.replace('archived','Archived') + '\n[ref]')
  put('docs/a.md','<a href="../' + archived + '">history</a>')
  put(notes + 'README.md','[old](archived/' + stem + '.md)')
  assert.deepEqual(new Set(run().issues.map(i => i.path)),new Set(['README.md','AGENTS.md','docs/a.md',notes+'README.md']))
  remove('docs')
  remove('AGENTS.md')
  remove(notes+'README.md')
  put('README.md','[rules](' + notes + 'archived/AGENTS.md)\n~~~\n[old](' + archived + ')\n~~~')
  put(notes+'archived/AGENTS.md','Archive rules')
  assert.ok(run().ok)
})

test('never follows linked ancestors, files or link targets, including encoded escape paths', t => {
  const {file,put,run,remove} = project(t)
  put('../outside/secret.md','secret text')
  symlinkSync('../outside',file('.agents'),'dir')
  assert.match(messages(run()),/符号链接/)
  remove('.agents')
  put(implemented,en+'[outside](../../../../%2E%2E/outside/secret.md)')
  assert.match(messages(run()),/相对路径/)
  symlinkSync('../outside',file('alias'),'dir')
  put(implemented,en+'[via](../../../../alias/../README.md)')
  assert.match(messages(run()),/符号链接/)
  remove(implemented)
  symlinkSync(file('../outside/secret.md'),file(implemented))
  const result = run()
  assert.match(messages(result),/符号链接/)
  assert.doesNotMatch(JSON.stringify(result),/secret/)
})

test('first archive requires the complete baseline group and only one new, identical date line per language', t => {
  const {put,remove,run,commit} = project(t)
  const crlf = en.trimEnd().replaceAll('\n','\r\n')
  put(implemented,zh)
  put(pathOf('implemented','.en'),crlf)
  const base = commit()
  remove(notes+'implemented')
  put(archived,archiveNoteText(zh,stamp))
  assert.match(messages(run(base,policy)),/缺少译本/)
  assert.match(messages(run(base)),/完整语言组/)
  const sibling = pathOf('archived','.en')
  assert.ok(run(base,policy).issues.some(issue => issue.path === sibling))
  put(notes+'archive-lock.json',JSON.stringify({version:1,files:{}}))
  assert.match(messages(run(undefined,policy)),/缺少译本/)
  remove(notes+'archive-lock.json')
  put(sibling,archiveNoteText(crlf,'2026-03-02'))
  assert.match(messages(run(base,policy)),/日期须一致/)
  put(sibling,archiveNoteText(crlf,'9999-01-01'))
  assert.match(messages(run(base,policy)),/不晚于/)
  put(sibling,archiveNoteText(crlf,'2026-02-27'))
  assert.match(messages(run(base,policy)),/不早于/)
  for (const change of [crlf+'\n',crlf.replace('Problem','Issue'),crlf.replaceAll('\r\n','\n')]) {
    put(sibling,archiveNoteText(change,stamp))
    assert.match(messages(run(base,policy)),/只能/)
  }
  put(sibling,archiveNoteText(crlf,stamp))
  assert.ok(run(base,policy).ok)
  const sealed = commit()
  const other = {primary:'en',languages:['en','fr']}
  assert.ok(run(sealed,other).ok)
  put(pathOf('archived','.fr'),archiveNoteText(en,stamp))
  assert.match(messages(run(sealed,other)),/补译/)
  remove(pathOf('archived','.fr'))
  put(sibling,archiveNoteText(crlf,stamp)+' ')
  assert.match(messages(run(sealed,policy)),/已封存/)
  remove(notes)
  assert.match(messages(run(sealed,policy)),/已封存/)
})

test('archives cannot be fabricated from a proposal or moved from another category', t => {
  const {file,put,remove,run,commit} = project(t)
  put(pathOf('proposed'),proposed)
  const base = commit()
  remove(pathOf('proposed'))
  put(archived,archiveNoteText(en,stamp))
  assert.match(messages(run(base)),/基线 implemented/)
  assert.equal(run('HEAD').ok,false)
  assert.equal(run('0'.repeat(40)).ok,false)
  remove(archived)
  put(implemented,en)
  const shipped = commit()
  remove(implemented)
  put(archived.replace('process','testing'),archiveNoteText(en,stamp))
  assert.match(messages(run(shipped)),/基线 implemented/)
  renameSync(file(archived.replace('process','testing')),file(archived))
  assert.ok(run(shipped).ok)
})

test('the factory ships all four states with bilingual instructions and all six category directories', () => {
  const root = join(import.meta.dirname,'..')
  assert.deepEqual(noteCategories,['feature','bug-fix','simplification','architecture','process','testing'])
  for (const state of ['proposed','implemented','rejected','archived']) {
    const dir = join(root,notes,state)
    for (const file of ['AGENTS.md','AGENTS.en.md']) {
      const info = lstatSync(join(dir,file))
      assert.ok(info.isFile() && info.size > 0)
    }
    for (const category of noteCategories) assert.ok(lstatSync(join(dir,category)).isDirectory())
  }
  assert.deepEqual(checkNotes(root,policy).issues,[])
})
