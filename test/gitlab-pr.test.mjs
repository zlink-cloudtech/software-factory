import test from 'node:test'
import assert from 'node:assert/strict'
import {gitlabPR} from '../src/adapters/gitlab-pr.mjs'

const slug = 'TestOrg/team/sub/sample'
const encoded = 'projects/' + encodeURIComponent(slug)
const head = 'a'.repeat(40), prBase = 'b'.repeat(40), mergeCommit = 'c'.repeat(40)
const branch = 'factory/T-1-' + head.slice(0,12), ref = 'refs/heads/' + branch
const web = 'https://gitlab.com/' + slug
const pr = {number:42,url:web + '/-/merge_requests/42'}
const input = {action:'open',item:{id:'T-1',head,prBase,title:'PRIVATE',body:'PRIVATE'},baseBranch:'main',cwd:'/mock'}
const sync = {...input,action:'sync',item:{...input.item,pr}}
const repo = {id:7,path_with_namespace:slug,web_url:web,default_branch:'main'}
const opened = {iid:42,web_url:pr.url,state:'opened',project_id:7,source_project_id:7,target_project_id:7,
  source_branch:branch,target_branch:'main',sha:head,diff_refs:{head_sha:head,start_sha:prBase,base_sha:prBase}}
const merged = {...opened,state:'merged',merge_commit_sha:mergeCommit}
const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}

function mock(options = {}) {
  const calls = []
  function exec(name,args,cwd) {
    assert.equal(cwd,input.cwd)
    calls.push([name,...args])
    if (name === 'git') {
      if (args[0] === 'remote') return args.includes('--push')
        ? options.push ?? 'git@gitlab.com:' + slug + '.git\n'
        : options.fetch ?? 'https://gitlab.com/' + slug + '.git\n'
      if (args[0] === 'ls-remote') {
        const target = args.at(-1)
        const commit = target === ref ? options.existing : options.base ?? prBase
        return commit ? commit + '\t' + target + '\n' : ''
      }
      if (args.includes('push')) return ''
    }
    if (name === 'glab') {
      assert.deepEqual(args.slice(0,4),['api','--hostname','gitlab.com','--method'])
      const [path,query] = args[5].split('?')
      if (path === encoded) return JSON.stringify(options.repo ?? repo)
      if (path === encoded + '/merge_requests/42') return JSON.stringify(options.data ?? merged)
      if (path === encoded + '/merge_requests') {
        if (args[4] === 'POST') return JSON.stringify(options.created ?? opened)
        assert.deepEqual(Object.fromEntries(new URLSearchParams(query)),
          {state:'opened',source_branch:branch,target_branch:'main'})
        return JSON.stringify(options.matches ?? [])
      }
    }
    assert.fail('unexpected command ' + name + ' ' + args.join(' '))
  }
  return {exec,calls}
}
const writes = calls => calls.some(c => c.includes('push') || c.includes('POST'))

test('GitLab MR open URL-encodes subgroup paths and creates just the candidate ref',operator,() => {
  const {exec,calls} = mock()
  assert.deepEqual(gitlabPR(input,exec),pr)
  assert.ok(calls.some(c => c[0] === 'glab' && c[6] === 'projects/TestOrg%2Fteam%2Fsub%2Fsample'))
  assert.deepEqual(calls.filter(c => c.includes('push')),[
    ['git','-c','remote.origin.mirror=false','push','--no-follow-tags','--recurse-submodules=no',
      '--force-with-lease=' + ref + ':','origin',head + ':' + ref]
  ])
  assert.ok(!JSON.stringify(calls).includes('PRIVATE'))
  const post = calls.find(c => c.includes('POST'))
  assert.ok(post.includes('source_branch=' + branch) && post.includes('target_branch=main'))
})

test('GitLab exact retry reuses both ref and open MR, accepting ssh:// origins',operator,() => {
  const {exec,calls} = mock({existing:head,matches:[opened],fetch:'ssh://git@gitlab.com/' + slug})
  assert.deepEqual(gitlabPR(input,exec),pr)
  assert.ok(!writes(calls))
})

test('GitLab foreign origins, base drift and branch collisions fail before push',operator,() => {
  for (const options of [
    {fetch:'https://gitlab.com.example.com/' + slug},{fetch:'https://token@gitlab.com/' + slug},
    {fetch:'https://gitlab.example.com/' + slug},{fetch:'https://gitlab.com/sample'},
    {fetch:'https://gitlab.com/TestOrg/../sample'},{fetch:'https://gitlab.com/TestOrg/sample?x=1'},
    {push:'git@gitlab.com:user/fork'},{push:'git@gitlab.com:' + slug + '\ngit@gitlab.com:' + slug + '\n'},
    {repo:{...repo,default_branch:branch}},{repo:{...repo,path_with_namespace:'other/project'}},
    {repo:{...repo,web_url:'https://evil.example/' + slug}},
    {base:mergeCommit},{existing:mergeCommit}
  ]) {
    const {exec,calls} = mock(options)
    assert.throws(() => gitlabPR(input,exec),/origin|远端|基线/)
    assert.ok(!writes(calls))
  }
  assert.throws(() => gitlabPR({...input,baseBranch:branch},mock().exec),/基线/)
  assert.throws(() => gitlabPR({...input,action:'merge'},mock().exec),/无效/)
  assert.throws(() => gitlabPR({...input,item:{...input.item,head:'x'}},mock().exec),/无效/)
})

test('GitLab open rejects ambiguous or changed evidence, including fork MRs',operator,() => {
  for (const matches of [
    [opened,opened],[merged],[{...opened,source_project_id:8}],[{...opened,target_project_id:8}],
    [{...opened,diff_refs:{...opened.diff_refs,start_sha:mergeCommit}}],[{...opened,sha:mergeCommit}],
    [{...opened,web_url:'https://gitlab.com/other/x/-/merge_requests/42'}]
  ]) assert.throws(() => gitlabPR(input,mock({existing:head,matches}).exec),/MR/)
  assert.throws(() => gitlabPR(input,mock({created:{...opened,source_branch:'other'}}).exec),/MR/)
})

test('GitLab sync distinguishes merged, closed and incomplete or mismatched evidence without writes',operator,() => {
  const {exec,calls} = mock()
  assert.deepEqual(gitlabPR(sync,exec),{mergeCommit})
  assert.ok(!writes(calls))
  assert.deepEqual(gitlabPR(sync,mock({data:{...merged,state:'closed',merge_commit_sha:null}}).exec),{closed:true})
  assert.deepEqual(gitlabPR(sync,mock({data:{...merged,merge_commit_sha:null,squash_commit_sha:mergeCommit}}).exec),{mergeCommit})
  for (const data of [opened,{...merged,state:'locked'},{...merged,merge_commit_sha:null},
    {...merged,merge_commit_sha:'abc'},{...merged,web_url:pr.url + '9'},{...merged,iid:12},
    {...merged,sha:mergeCommit},{...merged,source_branch:'other'},{...merged,target_branch:'main2'},
    {...merged,source_project_id:8},{...merged,project_id:8}
  ]) assert.throws(() => gitlabPR(sync,mock({data}).exec),/MR|合并/)
  assert.throws(() => gitlabPR({...sync,item:{...sync.item,pr:undefined}},mock().exec),/MR/)
})

test('GitLab adapter refuses factory workers',() => {
  const saved = process.env.FACTORY_WORKER
  process.env.FACTORY_WORKER = '1'
  try {
    const {exec,calls} = mock()
    assert.throws(() => gitlabPR(input,exec),/工作进程/)
    assert.equal(calls.length,0)
  } finally {
    if (saved === undefined) delete process.env.FACTORY_WORKER
    else process.env.FACTORY_WORKER = saved
  }
})
