import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {githubPR} from '../src/pull-request.mjs'

const slug = 'TestOrg/sample'
const head = 'a'.repeat(40), prBase = 'b'.repeat(40), mergeCommit = 'c'.repeat(40)
const branch = 'factory/T-1-' + head.slice(0,12), ref = 'refs/heads/' + branch
const pr = {number:42,url:'https://github.com/' + slug + '/pull/42'}
const input = {action:'open',item:{id:'T-1',head,prBase,title:'PRIVATE',body:'PRIVATE'},baseBranch:'main',cwd:'/mock'}
const sync = {...input,action:'sync',item:{...input.item,pr}}
const repo = {full_name:slug,default_branch:'main'}
const opened = {number:pr.number,html_url:pr.url,state:'open',head:{repo,sha:head,ref:branch},base:{repo,sha:prBase,ref:'main'}}
const merged = {...opened,state:'closed',merged:true,merge_commit_sha:mergeCommit}
const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}
function mock(options = {}) {
  const calls = []
  function exec(name,args,cwd) {
    assert.equal(cwd,input.cwd)
    calls.push([name,...args])
    if (name === 'git') {
      if (args[0] === 'remote') return args.includes('--push')
        ? options.push ?? 'git@github.com:' + slug + '.git\n'
        : options.fetch ?? 'https://github.com/' + slug + '.git\n'
      if (args[0] === 'ls-remote') {
        const target = args.at(-1)
        const commit = target === ref ? options.existing : options.base ?? prBase
        return commit ? commit + '\t' + target + '\n' : ''
      }
      if (args.includes('push')) return ''
    }
    if (name === 'gh') {
      assert.deepEqual(args.slice(0,4),['api','--hostname','github.com','--method'])
      if (args[5] === 'repos/' + slug) return JSON.stringify(options.repo ?? repo)
      if (args[5] === 'repos/' + slug + '/pulls/42') return JSON.stringify(options.data ?? merged)
      if (args[5] === 'repos/' + slug + '/pulls')
        return JSON.stringify(args[4] === 'GET' ? options.matches ?? [] : options.data ?? opened)
    }
    assert.fail('unexpected command ' + name + ' ' + args.join(' '))
  }
  return {exec,calls}
}

test('explicit PR open creates just the candidate ref, without ticket contents',operator,() => {
  const {exec,calls} = mock()
  assert.deepEqual(githubPR(input,exec),pr)
  assert.deepEqual(calls.filter(c => c.includes('push')),[
    ['git','-c','remote.origin.mirror=false','push','--no-follow-tags','--recurse-submodules=no',
      '--force-with-lease=' + ref + ':','origin',head + ':' + ref]
  ])
  assert.ok(!JSON.stringify(calls).includes('PRIVATE'))
  assert.ok(calls.at(-1).includes('POST') && calls.at(-1).includes('base=main') && calls.at(-1).includes('head=' + branch))
})

test('an exact retry reuses both ref and open PR',operator,() => {
  const {exec,calls} = mock({existing:head,matches:[opened],fetch:'ssh://git@github.com/' + slug})
  assert.deepEqual(githubPR(input,exec),pr)
  assert.ok(!calls.some(c => c.includes('push') || c.includes('POST')))
})

test('foreign or ambiguous origins, base drift and branch collisions fail before push',operator,() => {
  for (const options of [
    {fetch:'https://github.com.example.com/' + slug},{fetch:'https://token@github.com/' + slug},
    {push:'git@github.com:user/fork'},{push:'git@github.com:' + slug + '\ngit@github.com:' + slug + '\n'},
    {repo:{...repo,default_branch:branch}},{repo:{...repo,full_name:'other/project'}},
    {base:mergeCommit},{existing:mergeCommit}
  ]) {
    const {exec,calls} = mock(options)
    assert.throws(() => githubPR(input,exec),/origin|远端|基线/)
    assert.ok(!calls.some(c => c.includes('push') || c.includes('POST')))
  }
  assert.throws(() => githubPR({...input,baseBranch:branch},mock().exec),/基线/)
})

test('open rejects ambiguous or changed evidence, including fork PRs',operator,() => {
  for (const matches of [
    [opened,opened],[merged],[{...opened,head:{...opened.head,repo:{full_name:'other/sample'}}}],
    [{...opened,base:{...opened.base,sha:mergeCommit}}]
  ]) assert.throws(() => githubPR(input,mock({existing:head,matches}).exec),/PR/)
})

test('sync distinguishes merged, closed and incomplete or mismatched evidence without writes',operator,() => {
  const {exec,calls} = mock()
  assert.deepEqual(githubPR(sync,exec),{mergeCommit})
  assert.ok(!calls.some(c => c.includes('push') || c.includes('POST')))
  assert.deepEqual(githubPR(sync,mock({data:{...merged,merged:false}}).exec),{closed:true})
  for (const data of [opened,{...merged,merged:undefined},{...merged,merge_commit_sha:null},
    {...merged,html_url:pr.url + '9'},{...merged,number:12},
    {...merged,head:{...merged.head,sha:mergeCommit}},{...merged,head:{...merged.head,ref:'other'}},
    {...merged,base:{...merged.base,ref:'main2'}},{...merged,head:{...merged.head,repo:null}},
    {...merged,base:{...merged.base,repo:{full_name:'other/sample'}}}
  ]) assert.throws(() => githubPR(sync,mock({data}).exec),/PR|合并/)
})

test('CLI validates actions, blocks worker publication and prevents local downgrade',t => {
  const cwd = mkdtempSync(join(tmpdir(),'factory-pr-'))
  t.after(() => rmSync(cwd,{recursive:true,force:true}))
  const cli = fileURLToPath(new URL('../bin/factory.mjs',import.meta.url))
  const invoke = (action,env = process.env) => spawnSync(process.execPath,[cli,'pr',action,'T-1'],{cwd,env,encoding:'utf8'})
  assert.equal(invoke('merge').status,2)
  assert.match(invoke('open',{...process.env,FACTORY_WORKER:'1'}).stderr,/工作进程/)
  assert.match(invoke('sync',{...process.env,FACTORY_ROLE:'build'}).stderr,/工作进程/)
  if (operator.skip) return
  mkdirSync(join(cwd,'.factory'))
  const config = join(cwd,'.factory/config.json')
  writeFileSync(config,'{}')
  assert.match(invoke('open').stderr,/delivery.mode/)
  writeFileSync(config,JSON.stringify({delivery:{mode:'pull-request'},baseBranch:'main'}))
  writeFileSync(join(cwd,'.factory/local.json'),JSON.stringify({delivery:{mode:'local'}}))
  assert.match(invoke('open').stderr,/本地配置/)
  for (const baseBranch of ['other',null,'']) {
    writeFileSync(join(cwd,'.factory/local.json'),JSON.stringify({baseBranch}))
    for (const action of ['open','sync']) assert.match(invoke(action).stderr,/本地配置.*baseBranch/)
  }
  writeFileSync(join(cwd,'.factory/local.json'),JSON.stringify({baseBranch:'main'}))
  assert.match(invoke('open').stderr,/ENOENT.*T-1/)
})

test('local settings cannot enable auto-merge or weaken project checks',operator,t => {
  const cwd = mkdtempSync(join(tmpdir(),'factory-auto-merge-'))
  t.after(() => rmSync(cwd,{recursive:true,force:true}))
  const cli = fileURLToPath(new URL('../bin/factory.mjs',import.meta.url))
  mkdirSync(join(cwd,'.factory'))
  const delivery = {mode:'pull-request',autoMerge:true}
  const project = {delivery,baseBranch:'main',merge:{mode:'risk-based'},protectedPaths:['src/'],
    check:['npm','test'],docs:{languages:['zh','en'],primary:'zh'}}
  function invoke(config,local) {
    writeFileSync(join(cwd,'.factory/config.json'),JSON.stringify(config))
    writeFileSync(join(cwd,'.factory/local.json'),JSON.stringify(local))
    const result = spawnSync(process.execPath,[cli,'pr','open','T-1'],{cwd,encoding:'utf8'})
    assert.notEqual(result.status,0)
    return result.stderr
  }
  for (const policy of [{mode:'pull-request'},{mode:'pull-request',autoMerge:false},{mode:'local'}])
    assert.match(invoke({...project,delivery:policy},{delivery}),/本地配置.*自动合并/)
  for (const local of [
    {merge:{mode:'auto'}},{merge:{mode:'risk-based',humanPaths:[]}},
    {protectedPaths:[]},{check:['true']},{checkEnv:['TEST']},{checkTimeoutMs:9999},
    {docs:{languages:['zh'],primary:'zh'}}
  ]) assert.match(invoke(project,local),/本地配置.*自动合并/)
  for (const local of [{runner:'dsh'},{delivery:{mode:'pull-request',autoMerge:false}}])
    assert.match(invoke(project,local),/ENOENT.*T-1/)
})
