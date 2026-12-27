import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const bin = fileURLToPath(new URL('../bin/factory.mjs',import.meta.url))
const demoToken = 'private_fake_loopback_worker_token'

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'factory-pipeline-cli-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cwd = join(dir,'checkout'), log = join(dir,'requests'), configFile = join(cwd,'.factory/config.json')
  const env = {HOME:dir,FACTORY_HOME:join(dir,'state'),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    PATH:[dir,dirname(process.execPath),process.env.PATH].join(delimiter)}
  const config = {team:'standard',runner:'codex',check:[process.execPath,'-e','process.exit(0)'],
    baseBranch:'main',workspaceProvider:'git',delivery:{mode:'pull-request'},issues:{provider:'gh'},
    pipelines:{provider:'gh',repository:'org/repo',readiness:'manual',operators:['operator']}}
  mkdirSync(join(cwd,'.factory'),{recursive:true})
  const git = (...args)=>execFileSync('git',args,{cwd,env,stdio:'pipe'})
  git('init','-b','main')
  git('config','user.name','CLI fixture')
  git('config','user.email','test@example.invalid')
  git('config','core.hooksPath','/dev/null')
  git('remote','add','origin','https://github.com/org/repo.git')
  function commit() {
    writeFileSync(configFile,JSON.stringify(config))
    git('add','.factory/config.json')
    git('commit','-m','test policy')
  }
  commit()
  const run = (args,extra={})=>spawnSync(process.execPath,[bin,...args],{
    cwd,env:{...env,...extra},timeout:10000,encoding:'utf8'})
  function fail(args,match,extra) {
    const result = run(args,extra)
    assert.equal(result.status,1,result.stderr)
    assert.match(result.stderr,match)
    assert.doesNotMatch(result.stderr+result.stdout,/private_fake|private body|private title/)
  }
  function read(...args) {
    const result = run(args)
    assert.equal(result.status,0,result.stderr)
    assert.doesNotMatch(result.stderr+result.stdout,/private_fake|private body|private title/)
    return JSON.parse(result.stdout)
  }
  // Use a real child process and stub only the platform CLI. Its environment
  // contains no ambient credentials, user configuration or telemetry endpoints.
  writeFileSync(join(dir,'gh'),`#!/usr/bin/env node
const [api,flag,host,option,method,path] = process.argv.slice(2)
const base = 'repos/org/repo/issues'
const label = {name:'factory:ready'}
const row = {number:17,id:217,title:'private title',html_url:'https://github.com/org/repo/issues/17',
  body:'Goal: private body\\nScope: export\\nAcceptance: valid columns',state:'open',labels:[label]}
if (api!=='api'||flag!=='--hostname'||host!=='github.com'||option!=='--method') process.exit(2)
require('node:fs').appendFileSync(${JSON.stringify(log)},method+' '+path+'\\n')
if (method==='GET' && path.startsWith(base+'?')) console.log(JSON.stringify([row]))
else if (method==='GET' && path.startsWith(base+'/17/events?')) console.log(JSON.stringify([
  {id:45,event:'labeled',actor:{type:'User',login:'operator'},label,created_at:'2026-01-02T00:00:00Z'}]))
else if (method==='POST' && path==='graphql') {
  require('node:fs').readFileSync(0)
  console.log(JSON.stringify({data:{repository:{issue:{...row,lastEditedAt:null}}}}))
} else process.exit(3)
`,{mode:0o700})
  const roster = join(dir,'workers.json')
  writeFileSync(roster,JSON.stringify([{id:'station',token:demoToken,
    teams:[{name:'backend',agent:'codex',capacity:1}]}]),{mode:0o600})
  return {dir,cwd,env,config,configFile,commit,read,fail,log,git,roster}
}

test('pipeline status is offline and scan persists a minimal authorized queue across CLI processes',t=>{
  const f = fixture(t)
  assert.deepEqual(f.read('pipeline','status'),[])
  assert.equal(existsSync(f.log),false)
  const [job] = f.read('scan')
  assert.equal(job.key,'gh:org/repo#17')
  assert.equal(job.state,'queued')
  assert.deepEqual(f.read('scan'),[job])
  const calls = readFileSync(f.log,'utf8')
  assert.equal(calls.split('POST graphql').length,3)
  assert.deepEqual(f.read('pipeline','status'),[job])
  assert.equal(readFileSync(f.log,'utf8'),calls)
  f.fail(['delivery','scan'],/autoMerge/)
})

test('missing operators, non-manual readiness, worker roles and local gate overrides fail before platform calls',t=>{
  const f = fixture(t)
  for (const role of [{FACTORY_WORKER:'1'},{FACTORY_ROLE:'review'}])
    f.fail(['scan'],/Workers cannot/,role)
  f.config.pipelines.operators = []
  f.commit()
  f.fail(['scan'],/operators/)
  f.config.pipelines.operators = ['operator']
  f.config.pipelines.readiness = 'auto'
  f.commit()
  f.fail(['scan'],/manual/)
  f.config.pipelines.readiness = 'manual'
  f.config.team = 'missing-fixture-team'
  f.commit()
  f.fail(['scan'],/团队/)
  writeFileSync(join(f.cwd,'.factory/local.json'),JSON.stringify({check:['true']}))
  f.fail(['scan'],/本地配置/)
  assert.equal(existsSync(f.log),false)
})

test('an installed team with no independent reviewer cannot start development',t=>{
  const {cwd,env,dir,log} = fixture(t)
  // Package the actual CLI against a temporary team definition. The original
  // source and built-in team stay untouched even when this test runs in parallel.
  const installed = join(dir,'package')
  mkdirSync(join(installed,'bin'),{recursive:true})
  mkdirSync(join(installed,'teams'))
  const source = dirname(dirname(bin))
  symlinkSync(join(source,'src'),join(installed,'src'),'dir')
  const cli = join(installed,'bin/factory.mjs')
  copyFileSync(bin,cli)
  const team = JSON.parse(readFileSync(join(source,'teams/standard.json'),'utf8'))
  delete team.roles.review
  writeFileSync(join(installed,'teams/standard.json'),JSON.stringify(team))
  const result = spawnSync(process.execPath,[cli,'development','run'],{cwd,env,encoding:'utf8',timeout:10000})
  assert.equal(result.status,1,result.stderr)
  assert.match(result.stderr,/Missing team role/)
  assert.equal(existsSync(log),false)
})

test('trusted base, committed policy and both push and fetch destinations are required',t=>{
  const f = fixture(t)
  writeFileSync(f.configFile,JSON.stringify({...f.config,runner:'dsh'}))
  f.fail(['scan'],/Commit policy/)
  f.git('restore','.factory/config.json')
  f.git('switch','-c','other')
  f.fail(['scan'],/base branch/)
  f.git('switch','main')
  f.git('remote','set-url','--push','origin','git@github.com:foreign/repo.git')
  f.fail(['scan'],/Origin/)
  f.git('remote','set-url','--push','origin','git@github.com:org/repo.git')
  f.git('remote','set-url','origin','https://github.com/foreign/repo.git')
  f.fail(['scan'],/Origin/)
  assert.equal(existsSync(f.log),false)
})

test('remote CLI refuses public, linked and malformed credential files and non-TLS listeners',t=>{
  const f = fixture(t)
  const start = ['start','--scheduler','--roster',f.roster,'--port','0']
  f.fail(['start','--scheduler'],/roster/)
  chmodSync(f.roster,0o644)
  f.fail(start,/private/)
  chmodSync(f.roster,0o600)
  const link = join(f.dir,'alias')
  symlinkSync(f.roster,link)
  f.fail(['worker','connect','http://127.0.0.1:1','--id','station','--token-file',link,'--once'],/private/)
  assert.equal(existsSync(f.log),false)
  f.fail([...start,'--host','192.0.2.1'],/TLS/)
  writeFileSync(f.roster,demoToken)
  f.fail(start,/roster|worker|清单|配置/i)
  writeFileSync(f.roster,JSON.stringify([{id:'local',token:demoToken}]))
  f.fail(start,/roster|worker/i)
})

test('scheduler-only CLI listens on loopback, stops cleanly and releases its project lock',async t=>{
  const f = fixture(t)
  const child = spawn(process.execPath,[bin,'start','--scheduler','--roster',f.roster,'--port','0'],{
    cwd:f.cwd,env:f.env,stdio:['ignore','pipe','pipe']})
  let stdout = '',stderr = '',port
  const kill = setTimeout(()=>child.kill('SIGKILL'),15000)
  child.stderr.on('data',chunk=>stderr+=chunk)
  child.stdout.on('data',chunk=>{
    stdout+=chunk
    const match = stdout.match(/"listening":\s*(\d+)/)
    if (!port && match) { port=Number(match[1]);child.kill('SIGTERM') }
  })
  try {
    const [code] = await once(child,'close')
    assert.equal(code,0,stderr)
    assert.ok(port>0)
    assert.doesNotMatch(stdout+stderr,/private_fake|private title|private body/)
    assert.equal(f.read('scan')[0].state,'queued')
  } finally { clearTimeout(kill) }
})
