import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { checkNoteLinks } from '../src/note-check.mjs'
import { docPolicy } from '../src/doc-policy.mjs'
import { checkReferences, localLinks } from '../src/doc-references.mjs'

const bilingual = {primary:'zh',languages:['en','zh']}
const manifest = 'docs/.factory-pages.json'
function project(t) {
  const dir = mkdtempSync(join(tmpdir(),'factory-references-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'repo')
  mkdirSync(root)
  function put(path, text) {
    mkdirSync(dirname(join(root,path)),{recursive:true})
    writeFileSync(join(root,path),text)
  }
  return {root,put,check:policy => checkReferences(root,policy)}
}

test('the factory declares the format of each authored page and uses valid references', () => {
  const root = join(import.meta.dirname,'..')
  const policy = docPolicy(JSON.parse(readFileSync(join(root,'.factory/config.json'),'utf8')))
  assert.equal(JSON.parse(readFileSync(join(root,manifest),'utf8'))['README.md'],'tutorial')
  assert.deepEqual(checkReferences(root,policy).issues,[])
})

test('all entry points, docs and active notes are sources, frozen records and evidence are not', t => {
  const {put,check} = project(t)
  const sources = ['README.md','AGENTS.en.md','docs/AGENTS.md','docs/sub/a.md',
    '.agents/notes/README.en.md','.agents/notes/AGENTS.md',
    ...['proposed','implemented','rejected'].map(state => '.agents/notes/' + state + '/process/n.md')]
  for (const path of [...sources,'README.draft.md','src/README.md','.agents/notes/archived/process/x.md',
    '.agents/notes/factory/report.md','.agents/notes/acceptance/test.md']) put(path,'# Text\n[bad](broken.md)')
  const report = check(bilingual)
  assert.equal(report.files,sources.length)
  assert.deepEqual(report.issues.map(i => i.path).sort(),sources.sort())
  assert.ok(report.issues.every(i => /第 2 行.*不存在.*broken.md/.test(i.message)))
})

test('headings, repeated slugs, explicit anchors, references, images and encoded paths resolve offline', t => {
  const {put,check} = project(t)
  put('docs/my (page).md',[
    '# **API** `web_fetch` [手册](#示例)', '示例','---','## Same','## Same-1','## Same',
    '<a id="Stable-ID"></a>',"<a name='old'></a>"
  ].join('\n'))
  put('media/icon.png','')
  put('README.md',[
    '# Home','[start](#home) [guide][a] [Same][] [Alias]',
    '[a]: docs/my%20(page).md?q=1#api-web_fetch-%E6%89%8B%E5%86%8C "Intro"',
    '[same]: <docs/my (page).md#same-2>', '[alias]: docs/my%20(page).md#Stable-ID',
    '[![icon](media/icon.png)](<docs/my (page).md#old> "Badge")',
    '[mail](mailto:me@example.invalid) [site](//example.invalid/) [web](https://example.invalid/%xx)'
  ].join('\n'))
  assert.deepEqual(check(),{ok:true,files:2,issues:[]})
  put('README.md',[
    '[x](#none) ![y](missing.png) [z][unknown] [bad](docs/%xx)',
    '[id]: docs/my%20(page).md#stable-id',
    '<img src="media/wrong.png"> <a href="missing.html">x</a>'
  ].join('\n'))
  assert.equal(check().issues.length,7)
})

test('examples cannot supply links, headings or explicit anchor IDs', t => {
  const {put,check} = project(t)
  const body = [
    '---','summary: "[fake](a)"','---','# Intro',
    '`[fake](a)` ``[fake](a)`` \\[fake](a)',
    '    [fake](a)','<!-- <a id="fake">','[fake](a) -->',
    '> ~~~~md','> [fake](a)','> ~~~','> ## Fake','> ~~~~',
    '- ```md','  [fake](a)','  ```',
    '```json','[fake](a)','```','[real](#fake)'
  ].join('\n')
  assert.deepEqual(localLinks('README.md',body).map(l => l.target),['#fake'])
  put('README.md',body)
  const {issues} = check()
  assert.equal(issues.length,1)
  assert.match(issues[0].message,/锚点不存在/)
})

test('nested list links block archiving, while indented and fenced examples are inert', t => {
  const {root,put,check} = project(t)
  const note = '.agents/notes/implemented/process/2026-01-01-live.md'
  const link = '[see](' + note + ')'
  const examples = [
    '    - ' + link, '', '- example', '', '      - ' + link, '',
    '    - ~~~md', '      - ' + link, '      ~~~', '', '# Notes'
  ]
  put('README.md',examples.join('\n'))
  assert.deepEqual(checkNoteLinks(root,[note]),[])
  assert.deepEqual(check().issues,[])
  for (const list of [
    '- item\n    - ', '- item\n\n    - ', '1. item\n    1. child\n        - ',
    '- item\n\t- ', '- item\n    - child\n      ', '> - item\n>     - '
  ]) {
    put('README.md',list + link)
    const references = check().issues
    assert.equal(references.length,1,list)
    assert.match(references[0].message,/目标不存在/)
    const retiring = checkNoteLinks(root,[note])
    assert.equal(retiring.length,1,list)
    assert.match(retiring[0].message,/即将归档/)
  }
})

test('wrapped URLs retain the source line, decoded path and uncollapsed route for archive checks', () => {
  const body = [
    '[see][id]', '[id]:','  ../.agents/notes/%61rchived/example.md#section',
    '[page](', '  ./sub/../other.md?key=value#intro', ')',
    '[invalid](../../out.md)'
  ].join('\n')
  const issues = []
  const result = localLinks('docs/index.md',body,issues)
  assert.deepEqual(result.map(link => [link.path,link.line,link.route]),[
    ['.agents/notes/archived/example.md',2,'docs/../.agents/notes/archived/example.md'],
    ['docs/other.md',4,'docs/./sub/../other.md']
  ])
  assert.equal(issues.length,1)
  assert.match(issues[0].message,/第 7 行/)
})

test('prefer the current language if available, while allowing a switch and unpaired fallback', t => {
  const {put,check} = project(t)
  const policy = docPolicy({docs:{primary:'fr',languages:['fr','zh-hant','en']}})
  put('README.md','[A](docs/a.b.md)')
  put('README.zh-hant.md','[Fr](README.md) [A](docs/a.b.zh-hant.md#文) [B](docs/b.md)')
  put('docs/a.b.md','# Page')
  put('docs/a.b.zh-hant.md','# 文')
  put('docs/b.md','# Page')
  assert.equal(check(policy).ok,true)
  put('README.md','[A](docs/a.b.zh-hant.md)')
  put('README.zh-hant.md','[A](docs/a.b.md)')
  const report = check(policy)
  assert.equal(report.issues.length,2)
  assert.ok(report.issues.every(i => /同语言/.test(i.message)))
})

test('reject local absolute paths, traversal, encoded separators, and source line references', t => {
  const {put,check} = project(t)
  put('../outside.md','# Outside')
  put('src/app.mjs','')
  const invalid = ['/src/app.mjs','file:///etc/hosts','../outside.md','%2e%2e%2foutside.md',
    '..%5Coutside.md','%2Fsrc/app.mjs','src/app.mjs#L12-L14']
  put('README.md',invalid.map(x => '[x](' + x + ')').join('\n') + '\n[app.mjs:12](src/app.mjs)')
  const report = check()
  assert.equal(report.issues.length,invalid.length+1)
  assert.equal(report.issues.filter(i => /行号/.test(i.message)).length,2)
})

test('do not follow source or target symlinks, including components before ..', t => {
  const {root,put,check} = project(t)
  put('../outside/hidden.md','[secret](secret)')
  put('README.md','[bad](alias/hidden.md#secret) [bad](alias/../README.md)')
  for (const name of ['.agents','docs','alias']) symlinkSync('../outside',join(root,name),'dir')
  const report = check()
  assert.equal(report.files,1)
  assert.ok(report.issues.filter(i => /符号链接/.test(i.message)).length >= 4)
  assert.doesNotMatch(JSON.stringify(report),/outside/)
})

test('an optional manifest covers only primary pages and checks tutorial and title structure', t => {
  const {put,check} = project(t)
  put('README.md','# Use\n[manual](docs/guide.md)')
  put('docs/guide.md','## No title')
  assert.equal(check().ok,true)
  for (const invalid of ['[','[]','null']) {
    put(manifest,invalid)
    assert.equal(check().ok,false)
  }
  put(manifest,JSON.stringify({'README.md':'tutorial','docs/guide.md':'article','docs/guide.en.md':'reference'}))
  const report = check(bilingual)
  for (const rule of ['一级标题','教程','主文 docs/guide.md','docs/guide.en.md']) {
    assert.ok(report.issues.some(i => i.message.includes(rule)))
  }
  put(manifest,JSON.stringify({'README.md':'tutorial','docs/guide.md':'reference'}))
  put('README.md','# Use\n1. [Read](docs/guide.md)\n2. Run')
  put('docs/guide.md','# Manual')
  assert.ok(check(bilingual).ok)
})

test('entry navigation must reach every page in each language, including cycles and direct children', t => {
  const {put,check} = project(t)
  put(manifest,JSON.stringify({'docs/index.md':'reference','docs/a.md':'reference','docs/sub/index.md':'reference'}))
  put('docs/index.md','# Index\n[unused]: a.md\n![img](sub/index.md)')
  put('docs/a.md','# A\n[Guide](sub/index.md)')
  put('docs/sub/index.md','# Guide\n[A](../a.md)')
  const report = check(bilingual)
  assert.equal(report.issues.filter(i => /孤页/.test(i.message)).length,2)
  assert.equal(report.issues.filter(i => /直属子页/.test(i.message)).length,2)
  put('docs/index.md','# Index\n[Start][a] [Guide](sub/index.md)\n[a]: a.md')
  put('docs/a.en.md','# A\n[中文](a.md)')
  assert.deepEqual(check(bilingual).issues.map(i => i.path),['docs/a.en.md'])
  put('docs/index.en.md','# Index\n[Start](a.en.md)')
  assert.deepEqual(check(bilingual).issues,[])
})
