import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {addMergeLabel,readBacklogIssue,scanBacklog,syncBacklogStatus} from '../src/backlog.mjs'

// The same suite runs as a project check in restricted worker processes.
// Keep their boundary intact even though this transport never uses a real CLI.
const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}
const before = '2026-12-19T00:00:00Z'
const grant = '2026-12-20T00:00:00Z'
const after = '2026-12-21T00:00:00Z'
const simple = 'Goal: Export CSV\nScope: Current page\nAcceptance criteria: Header matches the columns'
const generated = ['<!-- factory-ticket:task-A sha256:'+'f'.repeat(64)+' -->',
  '## 目标 · bug','- `正常导出`','## 范围','- `当前页`','## 非目标','- `其他页`',
  '## 任务拆解','- `T1 · 导出 → AC1`','## 验收标准','- `AC1 · 导出正确 · 验证方式 检查标题`'].join('\n')

function tracker(provider='gh') {
  const gh = provider === 'gh'
  const repository = gh ? 'org/project' : 'org/sub/project'
  const config = {pipelines:{provider,repository,operators:['owner'],readiness:'manual'}}
  const path = gh ? 'repos/org/project/issues' : 'projects/org%2Fsub%2Fproject/issues'
  const labels = names => gh ? names.map(name => ({name})) : names
  function issue(n,body=simple,names=['factory:ready']) {
    const row = {id:n,title:'导出首页数据',labels:labels(names),updated_at:after}
    return gh ? {...row,number:n,state:'open',body,html_url:'https://github.com/org/project/issues/'+n}
      : {...row,iid:n,state:'opened',description:body,web_url:'https://gitlab.com/org/sub/project/-/issues/'+n}
  }
  function event(id,label='factory:ready',created_at=grant) {
    const row = {id,label:{name:label},created_at}
    return gh ? {...row,event:'labeled',actor:{login:'Owner',type:'User'}}
      : {...row,action:'add',user:{username:'owner',state:'active'}}
  }
  const f = {issue,event,labels,rows:[issue(3)],events:[event(8)],edited:before,writes:[],config}
  const options = {exec:async (cli,args,root,{input})=>{
    assert.equal(cli,provider)
    const [api,hostname,host,methodFlag,method,url] = args
    assert.deepEqual([api,hostname,host,methodFlag],['api','--hostname',gh?'github.com':'gitlab.com','--method'])
    const [route,params] = url.split('?')
    const page = +new URLSearchParams(params).get('page')
    const slice = rows => JSON.stringify(rows.slice((page-1)*100,page*100))
    if (route === path) {
      assert.equal(new URLSearchParams(params).get('labels'),'factory:ready')
      return slice(f.rows)
    }
    if (route === 'graphql') {
      assert.match(JSON.parse(input).query,/lastEditedAt/)
      const {title,body,description} = f.rows[0]
      const data = gh ? {repository:{issue:{title,body,lastEditedAt:f.edited}}}
        : {namespace:{workItem:{title,widgets:[{description,lastEditedAt:f.edited}]}}}
      return JSON.stringify({data})
    }
    if (route.endsWith(gh ? '/events' : '/resource_label_events')) return slice(f.events)
    if (method === 'GET' && route === path+'/3') return JSON.stringify(f.rows[0])
    f.writes.push([method,route,input && JSON.parse(input)])
    if (input?.includes('close')) return JSON.stringify({...f.rows[0],state:'closed'})
    if (f.editOnWrite) f.edited = after
    return '[]'
  }}
  f.scan = () => scanBacklog('.',config,options)
  f.read = () => readBacklogIssue('.',config,3,options)
  f.sync = (item,status) => syncBacklogStatus('.',config,item,status,options)
  return f
}

for (const provider of ['gh','glab']) {
  test(provider+' accepts factory and bilingual human issues and ignores later comment/label timestamps',operator,async()=>{
    const f = tracker(provider)
    const slug = provider+':'+f.config.pipelines.repository
    f.rows = [f.issue(3,generated,['factory:ready','priority:P0','team:ui','capability:web','capability:csv'])]
    const [item] = await f.scan()
    assert.equal(item.ready,true)
    assert.equal(item.type,'bug')
    assert.equal(item.team,'ui')
    assert.equal(item.priority,0)
    assert.deepEqual(item.capabilities,['web','csv'])
    assert.equal(item.generation,'8')
    assert.equal(item.key,slug+'#3')
    f.rows = [f.issue(3,'目标：正常导出\n范围：当前页\n验收：列数一致\n类型：doc\n依赖：#1，#2\n优先级：P1\n团队：产品\n能力：web,api')]
    const zh = await f.read()
    assert.equal(zh.ready,true)
    assert.deepEqual(zh.dependsOn,[slug+'#1',slug+'#2'])
    assert.deepEqual(zh.capabilities,['web','api'])
    assert.equal(zh.priority,1)
    assert.equal(zh.type,'doc')
    assert.notEqual(zh.revision,item.revision)
    f.rows = [f.issue(3,simple,['Ready'])]
    f.events = [f.event(9,'Ready')]
    assert.equal((await f.read()).ready,false)
  })
  test(provider+' refuses missing authority, newer edits, revocation and closure',operator,async()=>{
    const f = tracker(provider)
    f.events = []
    assert.equal((await f.read()).ready,false)
    f.events = [{...f.event(9),actor:{type:'Bot',login:'owner'},user:{username:'owner'}}]
    assert.equal((await f.read()).ready,false)
    f.events = [f.event(8),{...f.event(10,'factory:ready',after),event:'unlabeled',action:'remove'}]
    assert.equal((await f.read()).ready,false)
    f.events = [f.event(8),f.event(11,'team:ui',after)]
    assert.equal((await f.read()).ready,false)
    f.events = [f.event(12)]
    f.edited = after
    assert.equal((await f.read()).ready,false)
    f.rows[0].labels = []
    assert.equal((await f.scan())[0].ready,false)
    f.rows[0].state = 'closed'
    assert.equal((await f.scan())[0].closed,true)
  })
  test(provider+' changes only owned status labels after checking revision and generation',operator,async()=>{
    const f = tracker(provider)
    const item = await f.read()
    f.rows[0].labels = f.labels(['factory:ready','factory:in-progress','custom'])
    f.events.push(f.event(12,'factory:in-progress',after))
    await f.sync(item,'in-review')
    if (provider === 'gh') assert.deepEqual(f.writes,[
      ['POST','repos/org/project/issues/3/labels',{labels:['factory:in-review']}],
      ['DELETE','repos/org/project/issues/3/labels/factory%3Ain-progress',undefined]
    ])
    else assert.deepEqual(f.writes,[['PUT','projects/org%2Fsub%2Fproject/issues/3',
      {add_labels:'factory:in-review',remove_labels:'factory:in-progress'}]])
    f.writes = []
    await f.sync(item,'in-progress')
    await assert.rejects(f.sync(item,'ready'))
    f.rows[0].title = 'Changed'
    await assert.rejects(f.sync(item,'blocked'),/版本/)
    f.events.push(f.event(13,'factory:ready',after))
    await assert.rejects(f.sync({...item,revision:(await f.read()).revision},'blocked'),/版本/)
    assert.deepEqual(f.writes,[])
  })
}
test('pages issues and events, skips PRs, blocks duplicate publications and repeated pages',operator,async()=>{
  const f = tracker()
  f.rows = [f.issue(3,generated),...Array.from({length:99},(_,i)=>({...f.issue(i+4),pull_request:{}})),f.issue(103,generated)]
  f.events = [...Array.from({length:100},(_,i)=>f.event(i+1,'other',before)),f.event(101)]
  const rows = await f.scan()
  assert.equal(rows.length,2)
  assert.ok(rows.every(r => !r.ready && r.reason.includes('重复') && r.generation === '101'))
  assert.equal((await f.read()).ready,false)
  f.rows.push(f.rows[0])
  await assert.rejects(f.scan(),/分页/)
})
test('fails closed on invalid intake fields, malformed input and CLI errors',operator,async()=>{
  const f = tracker()
  for (const body of ['Goal: hello',simple.replace('Current page','TODO'),simple+'\nPriority: P4',
    simple+'\nType: invalid',simple+'\nDepends on: #3',simple+'\n依赖: #1 #1',simple+'\n目标: second']) {
    f.rows = [f.issue(3,body)]
    assert.equal((await f.read()).ready,false)
  }
  await assert.rejects(scanBacklog('.',f.config,{exec:()=>{throw Error('private')}}),e=>!String(e).includes('private'))
  f.config.pipelines.repository = 'org/../evil'
  await assert.rejects(f.scan(),/仓库/)
})

for (const provider of ['gh','glab']) {
  test(provider+' closes the matching version only and detects edits between label and close',operator,async()=>{
    const f = tracker(provider)
    const item = await f.read()
    f.editOnWrite = true
    await assert.rejects(f.sync(item,'merged'),/审批/)
    assert.equal(f.writes.length,1)
    f.editOnWrite = false
    f.edited = before
    assert.equal((await f.sync(item,'merged')).closed,true)
    assert.deepEqual(f.writes.at(-1)[2],provider==='gh' ? {state:'closed'} : {state_event:'close'})
    f.rows[0].state = 'closed'
    await f.sync(item,'merged')
    assert.equal(f.writes.length,3)
  })
  test(provider+' verifies creator, branches, head and operator and never restores revoked merge grants',operator,async()=>{
    const gh = provider === 'gh'
    const f = tracker(provider)
    f.config.baseBranch = 'main'
    const {repository} = f.config.pipelines
    const repo = {full_name:repository,id:3,path_with_namespace:repository}
    const viewer = {id:8,login:'owner',type:'User',username:'owner',bot:false,state:'active'}
    const pr = {number:9,branch:'factory/abc',head:'a'.repeat(40)}
    const record = gh
      ? {number:9,state:'open',draft:false,user:{id:8},labels:f.labels(['custom']),
        base:{repo,ref:'main'},head:{repo,ref:pr.branch,sha:pr.head}}
      : {iid:9,state:'opened',draft:false,author:{id:8},labels:['custom'],source_project_id:3,
        target_project_id:3,target_branch:'main',source_branch:pr.branch,sha:pr.head}
    const project = gh ? 'repos/'+repository : 'projects/'+encodeURIComponent(repository)
    let events = []
    const exec = async (_,args,root,{input})=>{
      const [, , , ,method,url] = args
      if (url === 'user') return JSON.stringify(viewer)
      if (url === project) return JSON.stringify(repo)
      if (url.includes('events?')) return JSON.stringify(events)
      if (method === 'GET') return JSON.stringify(record)
      f.writes.push([method,url,JSON.parse(input)])
      return '{}'
    }
    const tag = () => addMergeLabel('.',f.config,pr,{exec})
    f.config.pipelines.operators = ['someone']
    await assert.rejects(tag(),/无权/)
    f.config.pipelines.operators = ['owner']
    f.config.baseBranch = 'stale'
    await assert.rejects(tag(),/版本/)
    f.config.baseBranch = 'main'
    pr.head = 'b'.repeat(40)
    await assert.rejects(tag(),/版本/)
    pr.head = 'a'.repeat(40)
    if (gh) record.head.repo = {full_name:'other/project'}
    else record.source_project_id = 8
    await assert.rejects(tag(),/身份/)
    if (gh) record.head.repo = repo
    else record.source_project_id = 3
    events = [{...f.event(4,'factory:merge'),event:'unlabeled',action:'remove'}]
    await assert.rejects(tag(),/撤销/)
    assert.deepEqual(f.writes,[])
    events = []
    await tag()
    assert.deepEqual(f.writes,[gh ? ['POST',project+'/issues/9/labels',{labels:['factory:merge']}]
      : ['PUT',project+'/merge_requests/9',{add_labels:'factory:merge'}]])
    events = [f.event(8,'factory:merge')]
    record.labels = f.labels(['custom','factory:merge'])
    await tag()
    assert.equal(f.writes.length,1)
  })
}

test('worker and role processes cannot contact the issue provider, even through injected transports',()=>{
  const module = new URL('../src/backlog.mjs',import.meta.url).href
  const script = `
    import assert from 'node:assert/strict'
    import {scanBacklog,readBacklogIssue,syncBacklogStatus,addMergeLabel} from ${JSON.stringify(module)}
    const config = {pipelines:{provider:'gh',repository:'org/repo',operators:['owner'],readiness:'manual'}}
    let calls = 0
    const options = {exec:()=>{ calls++; return '[]' }}
    for (const attempt of [
      scanBacklog('.',config,options),readBacklogIssue('.',config,3,options),
      syncBacklogStatus('.',config,{number:3},'in-progress',options),
      addMergeLabel('.',config,{number:3},options)
    ]) await assert.rejects(attempt,/工作进程/)
    assert.equal(calls,0)
  `
  for (const env of [{FACTORY_WORKER:'1'},{FACTORY_ROLE:'review'}])
    execFileSync(process.execPath,['--input-type=module','-e',script],{env})
})
