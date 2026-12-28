import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ensureIssue,issuePolicy} from '../src/issues.mjs'
import {exampleSpec} from './spec-examples.mjs'

const operator = {skip:'FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env}
const digest = 'a'.repeat(64)

function mock(t,provider = 'gh') {
  const root = fs.mkdtempSync(join(tmpdir(),'factory-issues-'))
  t.after(() => fs.rmSync(root,{recursive:true,force:true}))
  const github = provider === 'gh', host = github ? 'github.com' : 'gitlab.com'
  const slug = github ? 'Acme/project' : 'Acme/division/project'
  const project = github ? 'repos/'+slug : 'projects/'+encodeURIComponent(slug)
  const endpoint = github ? project+'/issues' : 'projects/13/issues'
  const base = 'https://'+host+'/'+slug+(github ? '/issues/' : '/-/issues/')
  const number = github ? 'number' : 'iid', url = github ? 'html_url' : 'web_url'
  const calls = [], rows = []
  const file = join(root,'.factory/state/issues/T-1.json')
  const spec = {...exampleSpec(),evidence:'PRIVATE',answers:['PRIVATE'],motivation:'PRIVATE'}
  const request = {id:'T-1',title:'PRIVATE',body:'PRIVATE',type:'feat',spec,digest}
  function row(n,data) {
    return {[number]:n,[url]:base+n,project_id:13,title:'Other',body:null,description:null,...data}
  }
  const state = {
    calls,rows,root,file,request,row,endpoint,posts:[],result:{provider,number:42,url:base+42,digest},
    fetch:'https://'+host+'/'+slug+'.git\n',push:'git@'+host+':'+slug+'\n',
    project:github ? {full_name:slug} : {id:13,path_with_namespace:slug},
    run: (fields={}) => ensureIssue(root,{provider},{...request,...fields},{exec})
  }
  async function exec(name,args,cwd,{input,signal}) {
    assert.equal(cwd,root)
    calls.push([name,...args])
    if (name === 'git') return args.includes('--push') ? state.push : state.fetch
    assert.equal(name,provider)
    assert.deepEqual(args.slice(0,4),['api','--hostname',host,'--method'])
    const method = args[4],path = args[5]
    if (method === 'POST') {
      assert.equal(path,endpoint)
      assert.deepEqual(args.slice(6),['--input','-'])
      assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).pending,true)
      const payload = JSON.parse(input)
      state.posts.push(payload)
      if (!state.invisible) rows.push(row(42,payload))
      if (state.failPost) throw Error('PRIVATE')
      return JSON.stringify({...rows.at(-1),...state.response})
    }
    assert.equal(method,'GET')
    assert.equal(input,undefined)
    if (path === project) return JSON.stringify(state.project)
    if (path === endpoint+'/42') return JSON.stringify(rows.find(r => r[number] === 42))
    assert.ok(path.startsWith(endpoint+'?state=all&'))
    if (!github) assert.ok(path.includes('scope=all'))
    const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
    if (state.list) return state.list(signal)
    return JSON.stringify(rows.slice((page-1)*100,page*100))
  }
  return state
}

test('issues defaults to gh, accepts only a strict provider and none makes no calls',async () => {
  assert.deepEqual(issuePolicy(),{provider:'gh'})
  for (const provider of ['gh','glab','none']) assert.deepEqual(issuePolicy({issues:{provider}}),{provider})
  for (const issues of [null,undefined,[],{},false,'none',{provider:'git'},{provider:'none',repo:'x'},Object.create({provider:'none'})])
    assert.throws(() => issuePolicy({issues}),/issues.provider/)
  assert.throws(() => issuePolicy(null))
  assert.deepEqual(await ensureIssue(null,{provider:'none'},null,{exec:assert.fail}),{provider:'none'})
})

for (const provider of ['gh','glab']) {
  test(provider+' creates from public spec fields on stdin only and rechecks the receipt',operator,async t => {
    const m = mock(t,provider)
    assert.deepEqual(await m.run(),m.result)
    assert.deepEqual(JSON.parse(fs.readFileSync(m.file,'utf8')),m.result)
    assert.equal(fs.statSync(m.file).mode & 0o077,0)
    assert.equal(m.posts.length,1)
    const payload = m.posts[0]
    const body = provider === 'gh' ? payload.body : payload.description
    const {goal,scope,nonGoals,scenarios,features} = m.request.spec
    for (const value of [goal,scope,nonGoals,scenarios[0].title,scenarios[0].acceptance[0].expected,scenarios[0].acceptance[0].verify,'AC1','F1',features[0].title,digest])
      assert.ok(body.includes(value),value)
    assert.doesNotMatch(body,/任务拆解/)
    assert.doesNotMatch(JSON.stringify(m.posts),/PRIVATE/)
    assert.doesNotMatch(JSON.stringify(m.calls),/PRIVATE|下单|T-1/)
    assert.deepEqual(await m.run(),m.result)
    assert.equal(m.calls.at(-1)[6],m.endpoint+'/42')
    fs.unlinkSync(m.file)
    assert.deepEqual(await m.run({previous:m.result}),m.result)
    assert.equal(m.posts.length,1)
  })

  test(provider+' recovers a closed issue on a later page without relying on local state',operator,async t => {
    const m = mock(t,provider)
    await m.run()
    fs.unlinkSync(m.file)
    m.rows[0].state = 'closed'
    const others = Array.from({length:100},(_,i) => m.row(i+100,{title:'[Factory T-10] Other'}))
    if (provider === 'gh') others[0] = {...m.rows[0],pull_request:{}}
    m.rows.unshift(...others)
    assert.deepEqual(await m.run(),m.result)
    assert.match(m.calls.at(-1)[6],/page=2$/)
    assert.equal(m.posts.length,1)
  })
}

test('origin changes during a lookup prevent both intent and creation',operator,async t => {
  for (const field of ['fetch','push','both']) {
    const m = mock(t)
    m.list = () => {
      if (field !== 'push') m.fetch = 'https://github.com/Other/PRIVATE'
      if (field !== 'fetch') m.push = 'git@github.com:Other/PRIVATE'
      return '[]'
    }
    await assert.rejects(m.run(),error => /origin/.test(error.message) && !/PRIVATE/.test(error.stack))
    assert.equal(fs.existsSync(m.file),false)
    assert.equal(m.posts.length,0)
  }
})

test('synchronous policy guard runs only after lookup and before intent, with sanitized errors',operator,async t => {
  const m = mock(t,'glab')
  let stale = false
  m.list = () => { stale = true; return '[]' }
  const verify = () => { if (stale) throw Error('PRIVATE') }
  for (const beforeCreate of [verify,() => false,async () => {throw Error('PRIVATE')}]) {
    await assert.rejects(m.run({beforeCreate}),error =>
      /配置校验失败/.test(error.message) && !/PRIVATE/.test(error.stack) && !error.cause)
    assert.equal(fs.existsSync(m.file),false)
    assert.equal(m.posts.length,0)
  }
  const controller = new AbortController()
  await assert.rejects(m.run({signal:controller.signal,beforeCreate:() => controller.abort()}),/取消/)
  assert.equal(fs.existsSync(m.file),false)
  let checks = 0
  const beforeCreate = () => {
    checks++
    assert.equal(fs.existsSync(m.file),false)
    assert.ok(m.calls.at(-1).includes('--push'))
  }
  assert.deepEqual(await m.run({beforeCreate}),m.result)
  assert.deepEqual(await m.run({beforeCreate}),m.result)
  assert.equal(checks,1)
  assert.equal(m.posts.length,1)
})

test('competing writers publish one intent and send at most one POST',operator,async t => {
  const m = mock(t)
  const outcomes = await Promise.allSettled([m.run(),m.run(),m.run()])
  assert.ok(outcomes.some(entry => entry.status === 'fulfilled'))
  assert.deepEqual(await m.run(),m.result)
  assert.equal(m.posts.length,1)
})

test('lost POST response is reconciled, never replayed while visibility is uncertain',operator,async t => {
  const m = mock(t)
  m.failPost = m.invisible = true
  await assert.rejects(m.run(),/Issue gh 失败/)
  await assert.rejects(m.run(),/未确认/)
  m.rows.push(m.row(42,m.posts[0]))
  assert.deepEqual(await m.run(),m.result)
  assert.equal(m.posts.length,1)
})

test('different spec, edited content, conflicting receipts and duplicate markers block creation',operator,async t => {
  const m = mock(t)
  await m.run()
  await assert.rejects(m.run({digest:'b'.repeat(64)}),/规格或内容/)
  await assert.rejects(m.run({previous:{...m.result,number:13}}),/回执/)
  m.rows[0].body += ' PRIVATE'
  await assert.rejects(m.run(),/规格或内容/)
  fs.unlinkSync(m.file)
  await assert.rejects(m.run(),/规格或内容/)
  m.rows[0].body = m.posts[0].body
  m.rows.push(m.row(43,m.posts[0]))
  await assert.rejects(m.run(),/重复/)
  assert.equal(m.posts.length,1)
})

test('unexpected repositories, foreign issue responses and invalid URLs fail closed',operator,async t => {
  const m = mock(t)
  const {fetch} = m
  for (m.fetch of ['',fetch+fetch,'https://PRIVATE@github.com/Acme/project','https://github.com.evil/Acme/project',
    'git@github.com:fork/project','https://github.com/Acme/..','https://github.com/Acme/project?PRIVATE']) {
    await assert.rejects(m.run(),/origin/)
  }
  m.fetch = fetch
  m.project.full_name = 'foreign/project'
  await assert.rejects(m.run(),/origin/)
  assert.equal(m.posts.length,0)
  for (const [provider,response] of [['gh',{html_url:'https://foreign/PRIVATE'}],['gh',{pull_request:{}}],
    ['glab',{project_id:99}],['glab',{iid:1}]]) {
    const n = mock(t,provider)
    n.response = response
    await assert.rejects(n.run(),/来源/)
    assert.equal(JSON.parse(fs.readFileSync(n.file,'utf8')).pending,true)
  }
})

test('untrusted spec content, invalid ids, cancellation and unsafe state prevent publishing',operator,async t => {
  const m = mock(t)
  for (const scope of ['/tmp/PRIVATE','/tmp/<PRIVATE>','/tmp/<dir>/PRIVATE','/tmp/<missing-dir>.env',
    'name@example.com/package','`@org/ghp_PRIVATE`','`@org/pkg` https://example.com','/Users/PRIVATE/data','C:\\Users\\PRIVATE','~/PRIVATE','api_key=PRIVATE','Bearer PRIVATE',
    '登录邮箱 PRIVATE+work@example.org','用户＠测试.公司','口令：PRIVATE','口令=PRIVATE','访问www.example.com',
    '/home/PRIVATE/file','/private/PRIVATE','/custom/PRIVATE','/Users/PRIVATE','../PRIVATE',
    'sk_PRIVATE','sk-PRIVATE','ghp_PRIVATE','https://example.com/PRIVATE','-----BEGIN PRIVATE KEY-----']) {
    await assert.rejects(m.run({spec:{...m.request.spec,scope}}),/疑似/)
  }
  for (const id of ['../PRIVATE','-R','a\nb','x$(PRIVATE)']) await assert.rejects(m.run({id}),/无效/)
  await assert.rejects(m.run({signal:AbortSignal.abort(Error('PRIVATE'))}),/取消/)
  assert.equal(m.calls.length,0)
  fs.symlinkSync(m.root,join(m.root,'.factory'))
  await assert.rejects(m.run(),/目录无效/)
  assert.equal(m.posts.length,0)
})

test('versioned API routes are preserved in public issue fields',operator,async t => {
  const m = mock(t)
  const scope = 'GET /v1/users 或 /api/v2/users/42'
  await m.run({spec:{...m.request.spec,scope}})
  assert.ok(m.posts[0].body.includes(scope))
})

test('missing origin provides local setup guidance without echoing git errors',operator,async t => {
  const m = mock(t)
  const calls = []
  const exec = name => {
    calls.push(name)
    throw Error('fatal: No such remote origin at /Users/PRIVATE/project')
  }
  await assert.rejects(ensureIssue(m.root,issuePolicy(),m.request,{exec}),error =>
    /Git 仓库.*配置 origin/.test(error.message) && !/PRIVATE/.test(error.stack) && !error.cause)
  assert.deepEqual(calls,['git'])
  assert.equal(fs.existsSync(m.file),false)
})

test('clamp the title by code point but reject oversized bodies before calling git',operator,async t => {
  const m = mock(t)
  const spec = {...m.request.spec,goal:'🌟'.repeat(121)}
  const huge = {...spec, features:[...spec.features,...Array.from({length:40},(_,i)=>({id:'F'+(i+2),title:'甲'.repeat(1800),description:'乙'.repeat(1800)}))]}
  await assert.rejects(m.run({spec:huge}),/规格过长/)
  assert.equal(m.calls.length,0)
  await m.run({spec})
  assert.equal(m.posts[0].title,'[Factory T-1] '+'🌟'.repeat(120))
  assert.ok(m.posts[0].body.includes(spec.goal))
})

test('CLI, parse and list errors do not expose credentials or paths',operator,async t => {
  const m = mock(t)
  for (m.list of [() => {throw Error('PRIVATE')}, () => {throw Object.assign(Error('PRIVATE'),{code:'ENOENT'})},
    () => 'PRIVATE', () => '{"PRIVATE":true}', () => '[{"title":"PRIVATE"}]']) {
    await assert.rejects(m.run(),error => !/PRIVATE/.test(error.stack) && !error.cause)
  }
  assert.equal(m.posts.length,0)
})

test('real child processes receive the payload by stdin with approval keys removed',operator,t => {
  // Only our local stand-ins are on PATH. No real git or issue CLI can run.
  const m = mock(t)
  const executable = (name,code) => fs.writeFileSync(join(m.root,name),'#!'+process.execPath+'\n'+code,{mode:0o700})
  executable('git','console.log("git@github.com:Acme/project.git")')
  executable('gh',`
    const args = process.argv.slice(2)
    if (/PRIVATE|草稿|T-1/.test(args.join(' ')) || process.env.SYSTEM_ONE_API_KEY) process.exit(1)
    if (args[5] === 'repos/Acme/project') console.log('{"full_name":"Acme/project"}')
    else if (args[4] === 'GET') console.log('[]')
    else {
      const text = require('node:fs').readFileSync(0,'utf8')
      if (!text.includes('草稿') || text.includes('PRIVATE')) process.exit(1)
      console.log(JSON.stringify({...JSON.parse(text),number:42,html_url:'https://github.com/Acme/project/issues/42'}))
    }
  `)
  const adapter = new URL('../src/issues.mjs',import.meta.url)
  const script = `
    import {ensureIssue} from ${JSON.stringify(adapter.href)}
    import {readFileSync} from 'node:fs'
    const request = JSON.parse(readFileSync(0,'utf8'))
    console.log(JSON.stringify(await ensureIssue('.', {provider:'gh'}, request)))
  `
  const result = spawnSync(process.execPath,['--input-type=module','--eval',script],{
    cwd:m.root,encoding:'utf8',timeout:10000,env:{PATH:m.root,SYSTEM_ONE_API_KEY:'PRIVATE'},
    input:JSON.stringify({...m.request,previous:{provider:'none'}})
  })
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(JSON.parse(result.stdout),m.result)
})

test('public inline package examples and explicit temporary path placeholders survive publication unchanged',operator,async t=>{
  const m=mock(t)
  const scope='格式 `@org/pkg 0.8.0`。检查 `/tmp/<不存在的目录>` 和 `/tmp/<missing-dir>` 均未写入。'
  await m.run({spec:{...m.request.spec,scope}})
  // Published text is never silently rewritten: the original characters stay.
  assert.ok(m.posts[0].body.includes('@org/pkg 0.8.0'))
  assert.ok(m.posts[0].body.includes('/tmp/<不存在的目录>'))
  assert.ok(m.posts[0].body.includes('/tmp/<missing-dir>'))
})
