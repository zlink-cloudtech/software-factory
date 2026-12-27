import test from 'node:test'
import assert from 'node:assert/strict'
import {tryAutoMerge} from '../src/auto-merge.mjs'

const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}
const slug = 'Org/demo', repo = {full_name:slug}
const head = 'a'.repeat(40), prBase = 'b'.repeat(40), sha = 'c'.repeat(40)
const pr = {number:42,url:'https://github.com/' + slug + '/pull/42'}
const branch = 'factory/T-1-' + head.slice(0,12)
function fixture() {
  const item = {id:'T-1',head,prBase,pr,state:'pr-open',merge:{mode:'risk-based',reasons:[]}}
  const data = {number:42,html_url:pr.url,state:'open',draft:false,merged:false,mergeable:true,mergeable_state:'clean',
    head:{repo,sha:head,ref:branch},base:{repo,sha:prBase,ref:'main'}}
  const checks = [{context:'lint',integration_id:1},{context:'Check (Node 22)',integration_id:1}]
  const rules = [
    {ruleset_id:7,type:'pull_request',parameters:{required_approving_review_count:0}},
    {ruleset_id:7,type:'required_status_checks',parameters:{
      strict_required_status_checks_policy:true,required_status_checks:checks}}
  ]
  const policy = {id:7,target:'branch',enforcement:'active',bypass_actors:[]}
  const runs = checks.map(({context}) => ({
    name:context,app:{id:1},head_sha:head,status:'completed',conclusion:'success'
  }))
  const response = {merged:true,sha}
  const list = {total_count:2,check_runs:runs}
  const writes = []
  const final = structuredClone(data)
  let reads = 0
  function exec(command,args) {
    if (command === 'git' && args[0] === 'remote') return 'https://github.com/' + slug + '.git\n'
    if (command !== 'gh' || args[0] !== 'api' || args[2] !== 'github.com') throw Error('unexpected command')
    const [method,path,...fields] = args.slice(4)
    if (method !== 'GET') {
      writes.push([method,path,...fields])
      return JSON.stringify(response)
    }
    const target = path.slice(('repos/' + slug).length)
    switch (target) {
      case '/pulls/42':return JSON.stringify(++reads === 1 ? data : final)
      case '/rules/branches/main?per_page=100':return JSON.stringify(rules)
      case '/rulesets/7':return JSON.stringify(policy)
      case '/commits/' + head + '/check-runs?filter=latest&per_page=100':return JSON.stringify(list)
      default:throw Error('unexpected request')
    }
  }
  const input = {cwd:'/mock',item,baseBranch:'main'}
  return {item,data,final,rules,checks,policy,runs,list,response,writes,attempt:()=>tryAutoMerge(input,exec)}
}

test('only a verified low-risk candidate can request a SHA-pinned merge without bypass flags',operator,() => {
  const f = fixture(), before = structuredClone(f.item)
  assert.deepEqual(f.attempt(),{status:'merged'})
  assert.deepEqual(f.writes,[['PUT','repos/' + slug + '/pulls/42/merge','-f','sha=' + head]])
  assert.deepEqual(f.item,before)
})

test('skip manual approvals, mismatched or stale PRs, incomplete status evidence and bypasses',operator,() => {
  for (const change of [
    f => f.item.needsHuman = true,
    f => f.item.merge.decision = {action:'approve'},
    f => f.item.merge.reasons.push('diff-limit'),
    f => f.item.merge.mode = 'manual',
    f => f.item.state = 'pr-ready',
    f => f.data.state = 'closed',
    f => f.data.draft = true,
    f => f.data.merged = true,
    f => f.data.mergeable_state = 'blocked',
    f => f.data.mergeable = null,
    f => f.data.base.ref = 'other',
    f => f.data.head.repo = {full_name:'Other/demo'},
    f => f.data.head.ref = 'other',
    f => f.data.head.sha = sha,
    f => f.data.base.sha = sha,
    f => f.data.number = 43,
    f => f.data.html_url += '/extra',
    f => f.final.base.sha = sha,
    f => f.final.head.sha = sha,
    f => f.final.mergeable_state = 'behind',
    f => f.rules.pop(),
    f => f.rules.shift(),
    f => f.rules[0].parameters.required_approving_review_count = 1,
    f => f.rules[0].parameters.required_reviewers = [{}],
    f => f.rules[0].parameters.require_code_owner_review = true,
    f => f.rules[1].parameters.strict_required_status_checks_policy = false,
    f => f.policy.enforcement = 'evaluate',
    f => delete f.policy.bypass_actors,
    f => f.policy.bypass_actors.push({actor_type:'RepositoryRole'}),
    f => f.checks.length = 0,
    f => f.checks[0].integration_id = -1,
    f => f.runs[0].app.id = 2,
    f => f.runs[0].name = 'other',
    f => f.runs[1].head_sha = sha,
    f => f.runs[1].status = 'in_progress',
    f => f.runs[0].conclusion = 'skipped',
    f => f.runs[1].conclusion = 'neutral',
    f => f.runs[1].conclusion = 'failure',
    f => f.list.total_count++,
    f => { f.runs.push(f.runs[0]); f.list.total_count++ }
  ]) {
    const f = fixture()
    change(f)
    assert.notEqual(f.attempt().status,'merged',String(change))
    assert.deepEqual(f.writes,[],String(change))
  }
})

test('an ambiguous merge response never supplies a local receipt or triggers a retry',operator,() => {
  for (const patch of [{merged:false},{sha:null},{merged:'true'}]) {
    const f = fixture()
    Object.assign(f.response,patch)
    assert.deepEqual(f.attempt(),{status:'waiting'})
    assert.equal(f.writes.length,1)
    assert.equal(f.item.state,'pr-open')
  }
})

test('worker identity prevents any access to GitHub', t => {
  const saved = process.env.FACTORY_ROLE
  t.after(() => {
    if (saved === undefined) delete process.env.FACTORY_ROLE
    else process.env.FACTORY_ROLE = saved
  })
  process.env.FACTORY_ROLE = 'build'
  let called = false
  assert.deepEqual(tryAutoMerge({cwd:'/mock',item:fixture().item,baseBranch:'main'},() => {
    called = true
  }),{status:'unavailable'})
  assert.equal(called,false)
})
