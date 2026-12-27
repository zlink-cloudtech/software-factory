import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkDocs, checkDocChanges } from '../src/doc-check.mjs'

const bilingual = {primary:'en',languages:['zh','en']}
function project(t) {
  const dir = mkdtempSync(join(tmpdir(),'factory-doc-check-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'project')
  mkdirSync(root)
  function put(path, text) {
    mkdirSync(dirname(join(root,path)),{recursive:true})
    writeFileSync(join(root,path),text)
  }
  return {root,put}
}

test('single language and scoped corpus include active notes, README and dotted names', t => {
  const {root,put} = project(t)
  const pages = ['README','docs/help/getting.started',...['proposed','implemented','rejected'].map(
    stage => '.agents/notes/' + stage + '/feature/2026-01-02-idea')]
  for (const page of pages) put(page + '.md','# 标题')
  for (const name of ['docs/AGENTS','.agents/notes/AGENTS','.agents/notes/archived/feature/x',
    '.agents/notes/acceptance/test','.agents/notes/factory/report','src/README','README.draft']) {
    put(name + '.md','')
  }
  assert.deepEqual(checkDocs(root),{ok:true,files:5,issues:[]})
  assert.equal(checkDocs(root,{languages:['zh'],primary:'zh'}).ok,true)
  const policy = {primary:'zh',languages:['fr','zh','en']}
  assert.equal(checkDocs(root,policy).issues.length,10)
  for (const page of pages) {
    put(page + '.en.md','# Title')
    put(page + '.fr.md','# Titre')
  }
  assert.deepEqual(checkDocs(root,policy),{ok:true,files:15,issues:[]})
})

test('compares headings, fenced and inline code and local links while allowing translated anchors', t => {
  const {root,put} = project(t)
  const body = ['## API','[A](./api.md#guide) [B](#guide) ![C](image.jpg)','[ref]: api.md',
    '`one`, `two`','~~~js','# plain text','fn()','~~~'].join('\n')
  const translated = body.replace('API','接口').replaceAll('#guide','#指南')
    .replaceAll('api.md','api.zh.md').replace('`one`, `two`','`two` 与 `one`')
  put('README.md',body)
  put('README.zh.md',translated.replaceAll('\n','\r\n'))
  assert.equal(checkDocs(root,bilingual).ok,true)
  for (const [before,after,problem] of [['## 接口','# 接口','标题层级'],['fn()','fn(1)','代码块'],
    ['`one`','`ONE`','行内代码'],['api.zh.md','other.zh.md','相对链接'],['image.jpg','assets/image.jpg','相对链接']]) {
    put('README.zh.md',translated.replace(before,after))
    const report = checkDocs(root,bilingual)
    assert.equal(report.ok,false)
    assert.deepEqual(report.issues,[{path:'README.zh.md',message:problem + '与主文不一致 README.md'}])
  }
})

test('reports missing, orphaned, empty and nontext pages independently without leaking content', t => {
  const {root,put} = project(t)
  put('docs/lone.zh.md','孤立')
  put('docs/page.md','private prose')
  put('docs/empty.md','Text')
  put('docs/empty.zh.md','   ')
  put('docs/invalid.md','\0')
  const report = checkDocs(root,bilingual)
  assert.equal(report.ok,false)
  assert.doesNotMatch(JSON.stringify(report),/private prose|孤立/)
  assert.deepEqual(new Set(report.issues.map(x => x.path)),new Set([
    'docs/lone.zh.md','docs/page.zh.md','docs/empty.zh.md','docs/invalid.md','docs/invalid.zh.md'
  ]))
  assert.equal(checkDocChanges(root,bilingual,['docs/empty.md','docs/empty.zh.md']).ok,false)
  assert.equal(checkDocChanges(root,bilingual,['src/index.mjs']).files,0)
})

test('checks only changed pairs using supplied blobs and requires synchronized primary edits', t => {
  const {root,put} = project(t)
  const page = 'docs/foo.md'
  const translation = 'docs/foo.zh.md'
  const tracked = new Map([[page,'# A'],[translation,'# 甲']])
  put(translation,'# untracked')
  const run = paths => checkDocChanges(root,bilingual,paths,{read(path) {
    assert.ok([page,translation].includes(path))
    return tracked.get(path)
  }})
  assert.ok(run([page,translation,'AGENTS.md','docs/../hidden.md','../README.md']).ok)
  assert.equal(run(['src/app.mjs']).files,0)
  assert.match(run([page]).issues[0].message,/同步/)
  assert.ok(run([translation]).ok)
  tracked.delete(translation)
  assert.match(run([page,translation]).issues[0].message,/缺少译本/)
  tracked.delete(page)
  assert.ok(run([page,translation]).ok)
  tracked.set(translation,'# 甲')
  assert.match(run([page]).issues[0].message,/缺少主文/)
})

test('does not follow symlinks under docs or notes or read a linked counterpart', t => {
  const {root,put} = project(t)
  put('../outside/hidden.md','# external')
  put('../outside/notes/proposed/feature/idea.md','# external')
  put('docs/foo.md','# Foo')
  symlinkSync('../outside',join(root,'.agents'),'dir')
  symlinkSync('../../outside',join(root,'docs/sub'),'dir')
  symlinkSync('../../outside/hidden.md',join(root,'docs/foo.zh.md'))
  const report = checkDocs(root,bilingual)
  assert.equal(report.ok,false)
  assert.equal(report.files,1)
  assert.doesNotMatch(JSON.stringify(report),/hidden|idea|external/)
  assert.equal(checkDocChanges(root,bilingual,['docs/foo.md']).ok,false)
})

test('incremental checks reject edits to primary suffixes and disabled languages but allow deletions', t => {
  const {root,put} = project(t)
  const stale = ['README.zh.md','docs/a.en.md','.agents/notes/rejected/testing/x.zh.md']
  for (const name of stale) put(name,'# Out of scope')
  assert.deepEqual(checkDocs(root),{ok:true, files:0, issues:[]})
  assert.deepEqual(checkDocChanges(root,undefined,stale).issues.map(x => x.path),stale)
  assert.equal(checkDocChanges(root,undefined,stale,{read:() => undefined}).ok,true)
  const fr = {primary:'fr',languages:['fr','en']}
  put('docs/note.fr.md','# Titre')
  assert.match(checkDocChanges(root,fr,['docs/note.fr.md']).issues[0].message,/主文不使用语言后缀/)
  assert.equal(checkDocChanges(root,fr,['docs/AGENTS.fr.md']).files,0)
})

test('list types and counts, table dimensions and external links must agree', t => {
  const {root,put} = project(t)
  const page = ['# Title','- A','* B','1. C','','| Name | Value |','| -- | -- |',
    '| a | b |','| c | d |','','[manual](https://test.invalid/a#section)','<https://test.invalid/b>'].join('\n')
  const copy = page.replace('Title','标题').replace('Name','名称').replace('- A','* 甲')
  put('README.md',page)
  put('README.zh.md',copy)
  assert.ok(checkDocs(root,bilingual).ok)
  for (const [before,after,type] of [['* B','2. 乙','列表'],['* B','','列表'],['| c | d |','','表格'],
    ['| a | b |','| a | b | e |','表格'],['#section','#other','绝对链接'],['invalid/b','invalid/c','绝对链接']]) {
    put('README.zh.md',copy.replace(before,after))
    const result = checkDocs(root,bilingual)
    assert.deepEqual(result.issues.map(i => i.message.slice(0,type.length)),[type])
  }
  put('README.zh.md','<!-- placeholder -->')
  assert.match(checkDocs(root,bilingual).issues[0].message,/为空/)
})

test('noncanonical README names, Markdown extensions and translation suffixes cannot skip checks', t => {
  const {root,put} = project(t)
  const names = ['readme.md','README.ZH.md','README.defined.MD','docs/hello.MD','docs/guide.Zh.md',
    '.agents/notes/proposed/feature/new.En.md','.agents/notes/implemented/testing/case.Md']
  for (const name of names) put(name,'# Title')
  put('pkg/readme.md','# package')
  put('docs/readme/note.md','# A')
  put('docs/readme/note.zh.md','# 甲')
  put('docs/readme.md/other.md','# B')
  put('docs/readme.md/other.zh.md','# 乙')
  const full = checkDocs(root,bilingual)
  assert.deepEqual(full.issues.map(x => x.path).sort(),names.slice().sort())
  assert.deepEqual(checkDocChanges(root,bilingual,names).issues.map(x => x.path),names)
  assert.ok(checkDocChanges(root,bilingual,names,{read:() => undefined}).ok)
  assert.ok(checkDocChanges(root,bilingual,['pkg/readme.md']).ok)
  assert.ok(!checkDocChanges(root,bilingual,['pkg/readme.md'],{includePackageReadmes:true}).ok)
  put('other/README.md','# package')
  const report = checkDocChanges(root,bilingual,['other/README.md'],{includePackageReadmes:true})
  assert.equal(report.issues[0].path,'other/README.zh.md')
})

test('each reference use preserves link or image type and a translated local anchor', t => {
  const {root,put} = project(t)
  const source = ['[Manual][key]','![Photo][pic]','[Example][]','[Example]','[Use](other.md#intro)',
    '![Icon](https://example.org/a)','[key]: guide.md#title','[pic]: image.png','[Example]: example.md'].join('\n')
  const copy = source.replace('Manual','手册').replaceAll('key','引用').replaceAll('Example','示例')
    .replace('guide.md#title','guide.zh.md#标题').replace('other.md#intro','other.zh.md#前言')
  put('README.md',source)
  put('README.zh.md',copy)
  assert.ok(checkDocs(root,bilingual).ok)
  for (const [from,to] of [['[手册][引用]','手册'],['![Photo][pic]',''],['![Photo][pic]','[Photo][pic]'],
    ['![Icon]','[Icon]'],['#标题',''],['#前言','#'],['[示例][]','示例'],['[示例]\n','\n']]) {
    put('README.zh.md',copy.replace(from,to))
    assert.equal(checkDocs(root,bilingual).ok,false,from)
  }
})

test('previous tracked content prevents whitespace-only translation refreshes', t => {
  const {root} = project(t)
  const original = {'README.md':'# Old\n\nText','README.zh.md':'# 旧\n\n正文'}
  const current = {'README.md':'# New\n\nText','README.zh.md':'# 旧  \r\n正文\t\n\n'}
  function run(paths = Object.keys(current)) {
    return checkDocChanges(root,bilingual,paths,{read:path => current[path],readPrevious:path => original[path]})
  }
  assert.match(run().issues[0].message,/同步/)
  current['README.zh.md'] = '# 新\n\n正文'
  assert.ok(run().ok)
  current['README.md'] = '# Old  \r\nText\n'
  assert.ok(run(['README.md']).ok)
})

test('README deliveries leave frozen notes and evidence untouched but check active notes', t => {
  const {root} = project(t)
  const ignored = ['archived','factory','acceptance'].flatMap(name => [
    '.agents/notes/' + name + '/README.md', '.agents/notes/' + name + '/run/README.zh.md'
  ])
  const active = ['proposed','implemented','rejected'].map(name => '.agents/notes/' + name + '/process/README.md')
  const options = {includePackageReadmes:true, read(path) {
    assert.ok(!ignored.includes(path))
    return active.includes(path) ? '# Guide' : undefined
  }}
  assert.deepEqual(checkDocChanges(root,bilingual,ignored,options),{ok:true,files:0,issues:[]})
  const report = checkDocChanges(root,bilingual,[...ignored,...active],options)
  assert.deepEqual(report.issues.map(x => x.path),active.map(path => path.replace('.md','.zh.md')))
})
