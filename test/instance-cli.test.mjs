import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
test('instance survives a project upgrade and binds seven roles without reusing legacy assignments', t => {
  const home = mkdtempSync(join(tmpdir(), 'factory-home-'))
  t.after(() => rmSync(home, {recursive:true,force:true}))
  const cwd = join(home, 'project')
  const env = { ...process.env, HOME:home, USERPROFILE:home, PATH:home }
  mkdirSync(cwd)
  const run = (...args) => spawnSync(process.execPath,[cli,...args],{cwd,env,encoding:'utf8',timeout:4500})
  const json = (...args) => {
    const result = run(...args)
    assert.equal(result.status,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  const options = ['--team-name','Payment Ops','--bot-prefix','Pay']
  assert.equal(json('install','orca',...options,'--dry-run').dryRun,true)
  assert.equal(existsSync(join(cwd,'.factory')),false)
  assert.equal(run('install','dsh',...options).status,2)
  assert.equal(run('install','orca','--bot-prefix','bad/name').status,1)
  assert.equal(run('install','orca','--wait').status,2)
  json('install','orca',...options)
  const workflow = json('workflow')
  assert.deepEqual(workflow.orcaTeam,{name:'Payment Ops',prefix:'Pay'})
  assert.equal(workflow.bots.spec,'Pay Planner')
  assert.equal(workflow.bots.tech,'Pay Tech Planner')
  assert.deepEqual(workflow,JSON.parse(readFileSync(join(cwd,'.factory/tools/orca/workflow.json'))))
  assert.deepEqual(json('install','orca').changed,[])
  assert.equal(json('bots').scope,'project')
  writeFileSync(join(cwd,'.factory/config.json'),JSON.stringify({team:'standard',runner:'orca',orcaBots:{build:'Old'}}))
  const rows = Object.entries(workflow.bots).map(([id,name])=>({id,name,paused:false}))
  const register = arr => writeFileSync(join(home,'orca'),'#!'+process.execPath+'\nif(process.argv[3]!=="list")process.exit(2);console.log('+JSON.stringify(JSON.stringify({ok:true,result:{bots:arr}}))+')\n',{mode:0o755})
  register([])
  assert.match(run('install','orca','--bots','--wait','--team-name','Other','--bot-prefix','Pay').stderr,/前缀/)

  assert.equal(run('bots','--native').status,1)
  assert.equal(json('bots','--offer','--dry-run').offered.length,0)
  assert.match(run('run').stderr,/工单未领取/)
  for (const {id,name} of rows) {
    const dir = join(home,'.orca/bots',id)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'bot.json'),JSON.stringify({id,name}))
  }
  register(rows)
  assert.equal(json('bots','--native').ready,true)
  assert.match(run('run').stderr,/尚未绑定原生 ID/)
  const waiting = run('install','orca','--bots','--wait')
  assert.equal(waiting.status,1,waiting.stderr)
  assert.match(waiting.stderr,/群聊未确认/)
  assert.equal(JSON.parse(waiting.stdout).group.status,'pending')
  assert.ok(JSON.parse(waiting.stdout).changed.some(k=>k.includes('Pay Builder')))
  const report = json('bots')
  assert.equal(report.scope,'native')
  assert.equal(report.ok,true)
  assert.equal(report.bots.length,7)
  assert.deepEqual(json('install','orca','--bots').changed,[])
  register(rows.map((row,i)=>i ? row : {...row,id:'changed'}))
  const changed = run('bots','--native')
  assert.equal(changed.status,1)
  assert.match(changed.stdout,/id-mismatch/)
  assert.match(run('run').stderr,/工单未领取/)
})

test('Orca group names follow the team and remain independent of an explicit bot prefix', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'factory-group-cli-'))
  t.after(() => rmSync(cwd, {recursive:true,force:true}))
  const run = (...args) => spawnSync(process.execPath,[cli,...args], {
    cwd,env:{HOME:cwd, USERPROFILE:cwd, PATH:cwd}, encoding:'utf8', timeout:10000
  })
  const json = (...args) => {
    const result = run(...args)
    assert.equal(result.status,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  assert.deepEqual(json('install','orca','--dry-run').group,{name:'Factory Team',status:'planned'})
  assert.equal(existsSync(join(cwd,'.factory')),false)
  assert.equal(json('install','orca').group.status,'pending')
  assert.equal(json('workflow').orcaGroup,'Factory Team')
  assert.match(run('group').stderr,/七个原生机器人/)
  assert.equal(run('group','--wait','--dry-run').status,2)
  assert.equal(json('install','orca','--team-name','MyName').group.name,'MyName Team')
  const workflow = json('workflow')
  assert.equal(workflow.orcaGroup,'MyName Team')
  assert.ok(Object.values(workflow.bots).every(name => name.startsWith('MyName ')))
  assert.deepEqual(json('install','orca').changed,[])
  assert.deepEqual(json('install','orca','--team-name','Other','--bot-prefix','QA','--project-only').group,
    {name:'Other Team',status:'skipped'})
  assert.equal(json('workflow').bots.review,'QA Inspector')
  assert.equal(run('install','orca','--team-name','a'.repeat(60)).status,1)
  assert.equal(json('workflow').orcaGroup,'Other Team')
  assert.equal(run('install','orca','--project-only','--bots').status,2)
})
