import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { archiveNote, checkArchive } from '../src/note-archive.mjs'
import { checkNotes } from '../src/note-check.mjs'

const source = '.agents/notes/implemented/process/2025-02-28-review.md'
const target = source.replace('/implemented/','/archived/')
const translated = path => path.replace('.md','.zh.md')
const manifest = '.agents/notes/archive-lock.json'
const bilingual = {languages:['zh','en'],primary:'en'}
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const en = [
  '# Note: Review gates','','Status: implemented','','## Problem','Dead [link](missing.md).',
  '## Decision','Review first.  ','## Alternatives','Skipping loses evidence.',
  '## Impact and verification','Run the test.'
].join('\r\n')
const zh = [
  '# 笔记：评审门禁','','状态：implemented','','## 问题','[过期链接](missing.zh.md)。',
  '## 决策','先评审。','## 备选方案','跳过评审会丢失证据。',
  '## 影响与验证','运行测试。','',''
].join('\n')

function project(t) {
  const dir = mkdtempSync(join(tmpdir(),'factory-archive-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'repo')
  function put(path,data) {
    mkdirSync(dirname(join(root,path)),{recursive:true})
    writeFileSync(join(root,path),data)
  }
  const read = path => readFileSync(join(root,path),'utf8')
  const exists = path => existsSync(join(root,path))
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  function commit() {
    git('add','.')
    git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-qm','snapshot')
    return git('rev-parse','HEAD')
  }
  put(source,en)
  put(translated(source),zh)
  return {root,put,read,exists,git,commit}
}

test('dry-run is read-only and archive adds only a shared date, preserving CRLF, links and EOF', t => {
  const {root,read,exists,put} = project(t)
  assert.deepEqual(checkArchive(root,bilingual),{ok:true,files:0,issues:[]})
  const plan = archiveNote(root,bilingual,source,{dryRun:true})
  assert.deepEqual(plan.files,[{source,target},{source:translated(source),target:translated(target)}])
  assert.equal(exists('.agents/notes/archived'),false)
  assert.equal(exists(manifest),false)
  assert.equal(read(source),en)
  const {date} = archiveNote(root,bilingual,source)
  assert.match(date,/^\d{4}-\d\d-\d\d$/)
  assert.equal(read(target),en.replace('implemented','implemented\r\nArchived: ' + date))
  assert.equal(read(translated(target)),zh.replace('implemented','implemented\n归档：' + date))
  assert.equal(exists(source) || exists(translated(source)),false)
  assert.deepEqual(JSON.parse(read(manifest)),{version:1,files:{
    [target]:digest(read(target)),[translated(target)]:digest(read(translated(target)))
  }})
  for (const name of ['AGENTS.md','AGENTS.en.md','testing/.gitkeep']) put('.agents/notes/archived/' + name,'')
  const later = {primary:'fr',languages:['fr','de','en']}
  assert.deepEqual(checkArchive(root,later),{ok:true,files:2,issues:[]})
  assert.deepEqual(checkNotes(root,later),{ok:true,files:2,issues:[]})
  put(source.replace('review','another'),en)
  archiveNote(root,undefined,source.replace('review','another'))
  assert.deepEqual(checkArchive(root),{ok:true,files:3,issues:[]})
  assert.equal(JSON.parse(read(manifest)).files[target],digest(read(target)))
})

test('rejects wrong paths, incomplete or unexpected translations, invalid status and conflicting destinations', t => {
  const {root,read,exists,put} = project(t)
  for (const path of [target,translated(source),source.replace('implemented','rejected'),source.replace('implemented','proposed'),
    source.replace('process','../process'),source.replace('process','other'),source.replace('28','30'),'/' + source]) {
    assert.throws(() => archiveNote(root,bilingual,path),/主文/)
  }
  assert.throws(() => archiveNote(root,undefined,source),/整组/)
  rmSync(join(root,translated(source)))
  assert.throws(() => archiveNote(root,bilingual,source),/整组/)
  put(translated(source),zh.replace('implemented','proposed'))
  assert.throws(() => archiveNote(root,bilingual,source),/状态/)
  put(translated(source),zh.replace('missing.zh.md','other.md'))
  assert.throws(() => archiveNote(root,bilingual,source),/相对链接/)
  put(translated(source),zh)
  put(translated(target),'do not overwrite')
  assert.throws(() => archiveNote(root,bilingual,source),/清单|已存在/)
  assert.equal(read(translated(target)),'do not overwrite')
  assert.equal(read(source),en)
  assert.equal(read(translated(source)),zh)
  assert.equal(exists(target) || exists(manifest),false)
})

test('checks inbound links to every retiring language, ignoring examples, evidence and archived outbound links', t => {
  const {root,put,exists} = project(t)
  const link = '../' + translated(source).replace('review','%72eview') + '?ref=old#问题'
  put('docs/article.md','[link][id]\n\n[id]: <' + link + '>')
  assert.throws(() => archiveNote(root,bilingual,source,{dryRun:true}),/docs\/article.md/)
  assert.equal(exists(manifest),false)
  put('docs/article.md','`[example](' + link + ')`')
  put('.agents/notes/acceptance/log.md','[snapshot](../implemented/process/2025-02-28-review.md)')
  archiveNote(root,bilingual,source)
  assert.equal(checkArchive(root).ok,true)
})

test('rejects symlinks at source, directory, destination and lock, without reading through them', t => {
  const {root,put,read,exists} = project(t)
  put('../outside/secret','never print this')
  for (const path of ['.agents','.agents/notes','.agents/notes/implemented/process',translated(source),
    '.agents/notes/archived',manifest]) {
    const file = join(root,path)
    const directory = ![manifest,translated(source)].includes(path)
    const saved = exists(path)
    if (saved) renameSync(file,file + '-saved')
    symlinkSync(join(root,directory ? '../outside' : '../outside/secret'),file,directory ? 'dir' : 'file')
    assert.throws(() => archiveNote(root,bilingual,source),/符号链接/)
    const report = checkArchive(root)
    assert.doesNotMatch(JSON.stringify(report),/never print this|secret/)
    if (!path.includes('implemented')) assert.equal(report.ok,false)
    rmSync(file)
    if (saved) renameSync(file + '-saved',file)
  }
  assert.equal(read(source),en)
  assert.equal(read('../outside/secret'),'never print this')
  assert.equal(exists('../outside/archive-lock.json'),false)
})

test('closed manifest rejects missing, modified, misplaced and unsealed files, never resealing damage', t => {
  const {root,read,put,exists} = project(t)
  archiveNote(root,bilingual,source)
  const original = read(manifest)
  for (const invalid of ['bad private prose','null','{"version":1,"files":[]}',JSON.stringify({...JSON.parse(original),extra:true}),
    original.replace('sha256:','other:'),original.replace(target,'../outside')]) {
    put(manifest,invalid)
    const report = checkArchive(root)
    assert.equal(report.ok,false)
    assert.doesNotMatch(JSON.stringify(report),/private prose/)
  }
  rmSync(join(root,manifest))
  assert.equal(checkArchive(root).ok,false)
  put(manifest,original)
  put(target,read(target) + ' ')
  rmSync(join(root,translated(target)))
  const other = target.replace('review','another')
  put(other,'unsealed')
  assert.deepEqual(new Set(checkArchive(root).issues.map(x => x.path)),new Set([target,translated(target),other]))
  const next = source.replace('review','next')
  put(next,en)
  assert.throws(() => archiveNote(root,undefined,next),/sha256/)
  assert.equal(exists(next),true)
  assert.equal(read(manifest),original)
})

test('Git HEAD protects sources and old seals, and an explicit trusted base catches committed rewrites', t => {
  const {root,git,put,read,commit} = project(t)
  git('init','-q')
  git('config','core.autocrlf','false')
  const original = commit()
  rmSync(join(root,translated(source)))
  assert.throws(() => archiveNote(root,undefined,source),/基线/)
  put(translated(source),zh)
  put(source,en + ' ')
  assert.throws(() => archiveNote(root,bilingual,source,{dryRun:true}),/基线/)
  put(source,en)
  archiveNote(root,bilingual,source)
  assert.equal(checkNotes(root,bilingual,{base:original}).ok,true)
  const base = commit()
  assert.equal(checkArchive(root,bilingual,{base}).ok,true)
  const extra = target.replace('.md','.de.md')
  const extended = JSON.parse(read(manifest))
  put(extra,read(target))
  extended.files[extra] = digest(read(extra))
  put(manifest,JSON.stringify(extended))
  assert.equal(checkArchive(root).ok,false)
  rmSync(join(root,extra))
  delete extended.files[extra]
  put(manifest,JSON.stringify(extended))
  put(target,read(target) + ' ')
  const lock = JSON.parse(read(manifest))
  lock.files[target] = digest(read(target))
  put(manifest,JSON.stringify(lock))
  assert.equal(checkArchive(root).ok,false)
  commit()
  assert.equal(checkArchive(root,bilingual,{base}).ok,false)
  rmSync(join(root,manifest))
  rmSync(join(root,'.agents/notes/archived'),{recursive:true})
  for (const bad of [base,'HEAD','0'.repeat(40),'--help']) {
    assert.equal(checkArchive(root,bilingual,{base:bad}).ok,false)
  }
})

test('failed publication rolls back both originals, destinations, directories and the temporary manifest', t => {
  const {root,read,exists,put} = project(t)
  const previous = '{"version":1,"files":{}}'
  put(manifest,previous)
  const mock = t.mock.method(fs,'renameSync',() => { throw Error('simulated rename failure') })
  syncBuiltinESMExports()
  try { assert.throws(() => archiveNote(root,bilingual,source),/simulated rename/) }
  finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(read(source),en)
  assert.equal(read(translated(source)),zh)
  assert.equal(read(manifest),previous)
  assert.equal(exists('.agents/notes/archived') || exists(manifest + '.tmp'),false)
})
