import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { docPolicy, docPrompt } from '../src/doc-policy.mjs'
import { enqueue, run } from '../src/engine.mjs'
import { specReply } from './worker-fixture.mjs'
import { createInvoker } from '../src/invoke.mjs'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
const english = { languages: ['en'], primary: 'en' }
const bilingual = { languages: ['en','zh'], primary: 'zh' }
function temp(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),'factory-language-')))
  t.after(() => rmSync(cwd,{recursive:true,force:true}))
  return cwd
}

test('documentation language is explicit, normalized and independent of list order', () => {
  assert.deepEqual(docPolicy({runner:'dsh'}), english)
  assert.deepEqual(docPolicy({docs:{languages:['ZH'],primary:'zh'}}), {languages:['zh'],primary:'zh'})
  const docs = { languages: ['ZH-Hans','fr','En'], primary: 'FR' }
  assert.deepEqual(docPolicy({docs}),{ languages:['zh-hans','fr','en'], primary:'fr' })
  assert.match(docPrompt({docs}),/主语言为 fr.*X\.zh-hans\.md.*X\.en\.md/)
  assert.doesNotMatch(docPrompt({docs}),/X\.fr\.md/)
  for (const docs of [null,{},[],{languages:['en']},{primary:'zh'}, {...english, unknown:true},
    ...[[],['en','EN'],['zh'],['en','../fr'],['en',4],['en',''],['en','a b'],'en'].map(languages =>
      ({languages,primary:'en'}))]) assert.throws(() => docPolicy({docs}), /docs/)
})

test('factory docs check respects the project and local override without rewriting either', t => {
  const cwd = temp(t)
  const check = () => spawnSync(process.execPath,[cli,'docs','check'],{cwd,encoding:'utf8'})
  writeFileSync(join(cwd,'README.md'),'# 快速上手\n\n安装。')
  assert.deepEqual(JSON.parse(check().stdout).policy,english)
  execFileSync(process.execPath,[cli,'init'],{cwd})
  const file = join(cwd,'.factory/config.json')
  const config = JSON.stringify({docs:bilingual})
  writeFileSync(file,config)
  const missing = check()
  assert.equal(missing.status,1)
  assert.match(missing.stdout,/README\.en\.md/)
  const local = join(cwd,'.factory/local.json')
  writeFileSync(local,JSON.stringify({docs:{languages:['zh'],primary:'zh'}}))
  assert.equal(check().status,0)
  writeFileSync(local,JSON.stringify({docs:{languages:['zh']}}))
  assert.match(check().stderr,/primary/)
  rmSync(local)
  writeFileSync(join(cwd,'README.en.md'),'# Getting started\n\nInstall.')
  assert.equal(check().status,0)
  assert.equal(readFileSync(file,'utf8'),config)
})

test('all native roles share the same runtime policy and translation prompt',async t => {
  const cwd = temp(t)
  const roles = ['spec','tech','build','review','repair','approve']
  const team = {name:'test',roles:Object.fromEntries(roles.map(role=>[role,role]))}
  const invoke = createInvoker(cwd,{
    docs:bilingual,runner:'command',
    command:[process.execPath,'-e',`console.log(require('node:fs').readFileSync(0,'utf8'))
      console.log(({review:'PASS',approve:'MERGE'})[process.env.FACTORY_ROLE] || 'ok')`]
  },team)
  for (const role of roles) {
    const {text} = await invoke({cwd,role,ticket:{id:'a'}})
    assert.match(text,/主语言为 zh.*X\.en\.md/)
  }
  execFileSync(process.execPath,[cli,'build'],{cwd})
  for (const role of [...roles,'coordinator']) {
    for (const path of ['orca/bots/'+role+'/SKILL.md','codex/.codex/agents/'+role+'.toml',
      'dsh/skills/standard-dsh-'+role+'/SKILL.md']) {
      assert.match(readFileSync(join(cwd,'dist',path),'utf8'),/primary.*languages.*factory docs check/)
    }
  }
})

function repo(t, withReadme = true) {
  const root = temp(t)
  const git = (...args) => execFileSync('git',args,{cwd:root,stdio:'pipe'})
  git('init','-b','main')
  git('config','user.name','Factory test')
  git('config','user.email','test@example.invalid')
  git('config','commit.gpgsign','false')
  git('config','core.hooksPath','/dev/null')
  mkdirSync(join(root,'.factory/state'),{recursive:true}) // Legacy file-backed evidence.
  writeFileSync(join(root,'.gitignore'),'.factory/state/\n')
  if (withReadme) {
    writeFileSync(join(root,'README.md'),'# 旧版\n\n正文。')
    writeFileSync(join(root,'README.en.md'),'# Old\n\nBody.')
  }
  git('add','.')
  git('commit','-m','seed')
  return root
}

test('a legacy single-language project does not silently publish an unrequested translation', async t => {
  const root = repo(t)
  enqueue(root,{id:'single',title:'doc',body:'guide',dependsOn:[]})
  const [ticket] = await run(root,{issues:{provider:'none'},baseBranch:'main',maxRepairs:0,check:[process.execPath,'-v']},
    async task => {
      const {role,cwd} = task
      if (role === 'build') writeFileSync(join(cwd,'README.zh.md'),'# 额外译文')
      return specReply(task) ?? {text:role,verdict:{review:'PASS',approve:'MERGE'}[role]}
    })
  assert.equal(ticket.state,'held')
  const evidence = JSON.parse(readFileSync(join(root,'.factory/state/runs/single/1/0-check.json'),'utf8'))
  assert.equal(evidence.docs.ok,false)
  assert.equal(evidence.docs.issues[0].path,'README.zh.md')
})

test('a stale translation goes to repair and the commit pair is rechecked at integration', async t => {
  const root = repo(t)
  enqueue(root,{id:'pair',title:'doc',body:'translate',dependsOn:[]})
  const config = {docs:bilingual,issues:{provider:'none'},baseBranch:'main',check:[process.execPath,'-e','process.exit(0)']}
  const stages = []
  const [ticket] = await run(root,config,async task=>{
    const {role,cwd,feedback} = task
    stages.push(task.phase ?? role)
    if (role === 'build') {
      writeFileSync(join(cwd,'README.md'),'# 新版\n\n正文。')
      writeFileSync(join(cwd,'README.en.md'),'# Old  \n\nBody.\n')
    }
    if ((task.phase ?? role) === 'repair') {
      assert.match(feedback,/README\.en\.md/)
      writeFileSync(join(cwd,'README.en.md'),'# New\n\nBody.')
    }
    return specReply(task) ?? {text:role,verdict:{review:'PASS',approve:'MERGE'}[role]}
  })
  assert.equal(ticket.state,'merged',ticket.error)
  assert.deepEqual(stages,['spec','clarify','tech','spec-check','build','repair','review'])
  const evidence = phase => JSON.parse(readFileSync(join(root,'.factory/state/runs/pair/1',phase+'.json'),'utf8'))
  assert.equal(evidence('0-check').skipped,true)
  assert.equal(evidence('1-check').docs.ok,true)
  assert.equal(evidence('1-integration-check').docs.ok,true)
})

for (const [kind, file, translated, state] of [
  ['readme','readme.md',false,'held'],
  ['readme','README.MD',false,'held'],
  ['readme','pkg/README.md',false,'held'],
  ['readme','pkg/README.md',true,'merged'],
  ['software','pkg/README.md',false,'merged']
]) {
  test(kind + ' with ' + file + (translated ? ' and translation' : '') + ' is ' + state, async t => {
    const root = repo(t, false)
    enqueue(root,{id:'guide',title:'doc',body:'write',kind,dependsOn:[]})
    const config = {docs:bilingual,issues:{provider:'none'},baseBranch:'main',maxRepairs:0,check:[process.execPath,'-v']}
    const [ticket] = await run(root,config,async task=>{
      const {role,cwd} = task
      if (role === 'build') {
        mkdirSync(join(cwd,'pkg'))
        writeFileSync(join(cwd,file),'# 使用说明\n\n正文。')
        if (translated) writeFileSync(join(cwd,'pkg/README.en.md'),'# Guide\n\nBody.')
      }
      return specReply(task) ?? {text:role,verdict:{review:'PASS',approve:'MERGE'}[role]}
    })
    assert.equal(ticket.state,state,ticket.error)
    const evidence = JSON.parse(readFileSync(join(root,'.factory/state/runs/guide/1/0-check.json'),'utf8'))
    if (kind === 'readme') assert.equal(evidence.delivery.ok,true)
    assert.equal(evidence.docs.ok,state === 'merged')
  })
}

test('whitespace-only edits to primary text need no translation churn', async t => {
  const root = repo(t)
  enqueue(root,{id:'format',title:'doc',body:'format',dependsOn:[]})
  const config = {docs:bilingual,issues:{provider:'none'},baseBranch:'main',maxRepairs:0,check:[process.execPath,'-v']}
  const [ticket] = await run(root,config,async task=>{
    const {role,cwd} = task
    if (role === 'build') writeFileSync(join(cwd,'README.md'),'# 旧版   \n\n正文。\n')
    return specReply(task) ?? {text:role,verdict:{review:'PASS',approve:'MERGE'}[role]}
  })
  assert.equal(ticket.state,'merged',ticket.error)
})
