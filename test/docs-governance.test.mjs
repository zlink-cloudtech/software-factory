import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/factory.mjs',import.meta.url))
const source = '.agents/notes/implemented/process/2025-02-28-review.md'
const en = '# Note: Review\n\nStatus: implemented\n\n## Problem\nCoverage.\n## Decision\nReview first.\n## Alternatives\nSkipping loses evidence.\n## Impact and verification\nRun tests.\n'
const zh = '# 笔记：评审\n\n状态：implemented\n\n## 问题\n缺少覆盖。\n## 决策\n先评审。\n## 备选方案\n跳过会丢失证据。\n## 影响与验证\n运行测试。\n'

function project(t,docs) {
  const cwd = mkdtempSync(join(tmpdir(),'factory-docs-cli-'))
  t.after(() => rmSync(cwd,{recursive:true,force:true}))
  const put = (path,text) => writeFileSync(join(cwd,path),text)
  const git = (...args) => execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  const exists = path => existsSync(join(cwd,path))
  const run = (...args) => {
    const env = {...process.env}
    delete env.FACTORY_WORKER
    delete env.FACTORY_ROLE
    return spawnSync(process.execPath,[cli,'docs',...args],{cwd,env,encoding:'utf8'})
  }
  const ok = (...args) => {
    const result = run(...args)
    assert.equal(result.status,0,result.stderr + result.stdout)
    return JSON.parse(result.stdout)
  }
  mkdirSync(join(cwd,'.factory'))
  put('.factory/config.json',JSON.stringify({docs}))
  git('init','-q')
  const commit = () => {
    git('add','.')
    git('-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','docs')
    return git('rev-parse','HEAD')
  }
  return {run,ok,exists,put,commit}
}

test('English primary CLI scaffolds, checks and archives a group against a real Git base', t => {
  const {run,ok,exists,put,commit} = project(t,{primary:'en',languages:['en','zh']})
  assert.ok(ok('init','--dry-run').created.length)
  assert.equal(exists('.agents'),false)
  ok('init')
  assert.deepEqual(ok('init').created,[])
  assert.ok(ok('check').ok)
  put(source,en)
  put(source.replace('.md','.zh.md'),zh)
  const base = commit()
  assert.equal(ok('archive',source,'--dry-run').files.length,2)
  assert.ok(exists(source))
  ok('archive',source)
  assert.equal(exists(source),false)
  assert.equal(ok('check','--base',base).archives,2)
  const frozen = commit()
  put(source.replace('implemented','archived'),en)
  assert.equal(run('check','--base',frozen).status,1)
})

test('base-aware CLI rejects stale translations, bad baselines and edited disabled languages', t => {
  const {run,ok,put,commit} = project(t,{primary:'en',languages:['en','zh']})
  ok('init')
  put('README.md','# Setup\n\nStep one.')
  put('README.zh.md','# 安装\n\n第一步。')
  put(source,en)
  const other = source.replace('.md','.zh.md')
  put(other,zh)
  const base = commit()
  put('README.md','# Setup\n\nStep two.')
  assert.match(run('check','--base',base).stdout,/同步更新译本/)
  put('README.zh.md','# 安装\n\n第二步。')
  assert.ok(ok('check','--base',base).ok)
  assert.notEqual(run('check','--base','HEAD').status,0)
  put('.factory/config.json','{}')
  const changed = commit()
  assert.ok(ok('check','--base',changed).ok)
  put(other,zh+'改动。')
  assert.match(run('check','--base',changed).stdout,/未启用/)
})

test('default Git check rejects an archive without a committed source and edits to a rejection', t => {
  const {ok,put,commit,run} = project(t,{primary:'en',languages:['en']})
  ok('init')
  const rejected = source.replace('implemented','rejected').replace('review','vote')
  const decision = en.replace('Status: implemented','Status: rejected — cost').replace('## Decision','## Proposal')
  put(rejected,decision)
  commit()
  put(rejected,decision+'Rewrite.')
  assert.match(run('check').stdout,/改写已否决/)
  put(rejected,decision)
  put(source,en)
  const frozen = source.replace('implemented','archived')
  const text = en.replace('Status: implemented','Status: implemented\nArchived: 2025-03-01')
  const hash = createHash('sha256').update(text).digest('hex')
  put(frozen,text)
  put('.agents/notes/archive-lock.json',JSON.stringify({version:1,files:{[frozen]:'sha256:'+hash}}))
  assert.match(run('check').stdout,/基线 implemented/)
})
