import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { compareDocs } from '../scripts/check-doc-upstream.mjs'

const script = fileURLToPath(new URL('../scripts/check-doc-upstream.mjs',import.meta.url))
function project(t) {
  const root = mkdtempSync(join(tmpdir(),'doc upstream '))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  function put(path,data) {
    mkdirSync(dirname(join(root,path)),{recursive:true})
    writeFileSync(join(root,path),data)
  }
  function commit() {
    git('add','.')
    git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-qm','snapshot')
    return git('rev-parse','HEAD')
  }
  git('init','-q','--object-format=sha1')
  put('docs/AGENTS.md','private content')
  const base = commit()
  return {root,git,put,commit,base}
}

test('reports the complete scoped diff and commit IDs, ignoring working files and unrelated history', t => {
  const {root,git,put,commit,base} = project(t)
  put('src/main.ts','application')
  put('scripts/build.ts','build')
  put('.agents/skills/dsh-deploy/SKILL.md','deploy')
  commit()
  const additions = [
    '.agents/notes/implemented/testing/2026-01-01-测试.md',
    '.agents/skills/dsh-doc-writing/templates/new page.md',
    '.agents/skills/dsh-doc-writing/references/metadata-links-i18n.md',
    '.agents/skills/dsh-doc-writing/references/structure-hierarchy.md','scripts/verify-md-links.ts',
    '.agents/skills/dsh-archive-agent-notes/SKILL.md',
    '.agents/skills/dsh-translate-docs/SKILL.md',
    'docs/i18n/README.md','scripts/archived-agent-notes.spec.ts',
    'scripts/verify-repository-references.ts','scripts/verify-public-repository-links.ts',
    'scripts/verify-agent-note-format.ts','scripts/verify-agent-note-classification.ts',
    'scripts/agent-note-tree.ts','scripts/verify-archived-agent-notes.ts','scripts/verify-doc-ownership.spec.ts'
  ]
  for (const file of additions) put(file,'private content')
  put('docs/AGENTS.md','new rule')
  const target = commit()
  put('docs/AGENTS.md','uncommitted')
  put('scripts/verify-md-links.spec.ts','not tracked')
  const before = git('status','--porcelain')
  const report = compareDocs(root,undefined,base)
  assert.equal(report.target,target)
  assert.equal(report.relation,'ahead')
  assert.equal(report.shallow,false)
  assert.deepEqual(report.commits,{baseOnly:[],targetOnly:[target]})
  assert.deepEqual(report.changes,[...additions,'docs/AGENTS.md'].sort().map(path => ({
    status:path === 'docs/AGENTS.md' ? 'M' : 'A',path
  })))
  for (const path of additions.filter(path => !path.includes('testing/') && !path.includes('templates/'))) {
    assert.ok(report.missing.base.includes(path),path)
    assert.equal(report.missing.target.includes(path),false,path)
  }
  assert.ok(report.missing.base.includes('scripts/verify-agent-note-format.ts'))
  assert.doesNotMatch(JSON.stringify(report),/private content|uncommitted/)
  assert.equal(git('status','--porcelain'),before)
  const unchanged = compareDocs(root,base,base)
  assert.equal(unchanged.relation,'same')
  assert.deepEqual(unchanged.changes,[])
})

test('an older or diverged checkout cannot masquerade as a forward update', t => {
  const {root,git,put,commit,base} = project(t)
  put('docs/i18n/README.md','reviewed')
  const reviewed = commit()
  assert.equal(compareDocs(root,base,reviewed).relation,'behind')
  git('checkout','--detach','-q',base)
  rmSync(join(root,'docs/AGENTS.md'))
  const target = commit()
  const report = compareDocs(root,target,reviewed)
  assert.equal(report.relation,'diverged')
  assert.deepEqual(report.commits,{baseOnly:[reviewed],targetOnly:[target]})
  assert.deepEqual(report.changes,[{status:'D',path:'docs/AGENTS.md'},{status:'D',path:'docs/i18n/README.md'}])
  assert.ok(report.missing.target.includes('docs/AGENTS.md'))
})

test('CLI does not accept a baseline override, arbitrary refs or missing pinned history', t => {
  const {root,base,git} = project(t)
  for (const args of [[],[root],[root,base,base],[root,'--help']]) {
    const result = spawnSync(process.execPath,[script,...args],{encoding:'utf8'})
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
    assert.match(result.stderr,/用法|本地 Git|完整/)
  }
  for (const target of ['HEAD','--help',base.slice(0,8),git('rev-parse','HEAD:docs/AGENTS.md')]) {
    assert.throws(() => compareDocs(root,target,base),/完整/)
  }
})
