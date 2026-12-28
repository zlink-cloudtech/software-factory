import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { spawnSync, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { guideSetup, setupPlan } from '../src/adapters/orca-setup.mjs'

const team = { coordinator:{ description:'Coordinate the team.' } }
const instance = { name:'Payments', prefix:'Pay' }
const plan = setupPlan(team, instance)
const roster = count => ({
  ready: count === plan.bots.length,
  bots:plan.bots.map(({role,name},i) => i<count ?
    {role,name,id:'id-'+role,status:'ready'} : {role,name,status:'missing'})
})
const noUI = () => assert.fail('unexpected UI')
const options = { log:()=>{}, lock:fn=>fn(), prepare:noUI, wait:async()=>assert.fail('unexpected wait') }

test('guide from a clean roster, waiting for owner confirmations without reopening a form',async()=>{
  let ticks=0
  const forms=[]
  const final=await guideSetup(team,instance,{...options,
    inspect:()=>roster(Math.floor(ticks/2)), wait:async()=>{ ticks++ },
    prepare:bot=>forms.push(bot)
  })
  assert.deepEqual(final,roster(plan.bots.length))
  assert.deepEqual(forms,plan.bots)
  assert.match(forms[0].purpose,/Coordinate the team/)
})

test('inaccessible desktop falls back once, and registrations may arrive out of order',async()=>{
  const events=[]
  const answers=[roster(0),roster(0),roster(plan.bots.length)]
  answers[1].bots[3]=roster(plan.bots.length).bots[3]
  const final=await guideSetup(team,instance,{...options,
    inspect:()=>answers.shift(),wait:async()=>{}, log:text=>events.push(text),
    prepare:()=>{throw Error('screen locked')}
  })
  assert.equal(final.ready,true)
  assert.equal(events.filter(v=>v==='screen locked').length,1)
  assert.ok(events.some(line=>line.includes('Start from scratch')))
})

test('guide stops on existing names, pause, replacement, and missing previously pinned IDs',async()=>{
  const inspect=()=>roster(plan.bots.length)
  await assert.rejects(guideSetup(team,instance,{...options,inspect}),/未绑定/)
  const paused=roster(0)
  paused.bots[1].status='paused'
  await assert.rejects(guideSetup(team,instance,{...options,inspect:()=>paused}),/暂停/)
  const answers=[roster(0),roster(1),roster(plan.bots.length)]
  answers[2].bots[0].id='replacement'
  await assert.rejects(guideSetup(team,instance,{...options,prepare:()=>{},inspect:()=>answers.shift(),wait:async()=>{}}),/变更/)
  await assert.rejects(guideSetup(team,instance,{...options,expectedIds:{},inspect:()=>roster(0)}),/已绑定/)
  assert.equal((await guideSetup(team,instance,{...options,expectedIds:{},inspect})).ready,true)
})

test('ordinary terminal setup previews offline, binds seven new IDs and verifies the group without bot offers', t=>{
  const home=mkdtempSync(join(tmpdir(),'factory guided '))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const cwd=join(home,'project')
  mkdirSync(cwd)
  const cli=fileURLToPath(new URL('../bin/factory.mjs',import.meta.url))
  const env={HOME:home,USERPROFILE:home,PATH:home,TMPDIR:home}
  const run=(...args)=>spawnSync(process.execPath,[cli,'install',...args],{cwd,env,encoding:'utf8',timeout:15000})
  const args=['orca','--team-name','Payments','--bot-prefix','Pay','--setup']
  const preview=run(...args,'--dry-run')
  assert.equal(preview.status,0,preview.stderr)
  const setup=JSON.parse(preview.stdout).setup
  assert.deepEqual(setup.bots.map(b=>b.name),plan.bots.map(b=>b.name))
  assert.equal(setup.group,'Payments Team')
  assert.equal(setup.newGroupReply,'Pay Coordinator')
  assert.equal(existsSync(join(cwd,'.factory')),false)
  for (const flag of ['--wait','--project-only','--bots','--takeover']) assert.equal(run(...args,flag).status,2)
  assert.equal(run('codex','--setup').status,2)
  const rows=roster(plan.bots.length).bots
  const record={id:'room',hostId:'local',revision:1,replyMode:{kind:'bot',botId:'id-approve'},
    name:plan.group,members:rows.map(b=>({botId:b.id}))}
  const db=join(home,'Library/Application Support/Orca/orchestration.db')
  mkdirSync(dirname(db),{recursive:true})
  execFileSync('sqlite3',[db,"CREATE TABLE bot_groups(id,record); INSERT INTO bot_groups VALUES ('room','"+JSON.stringify(record)+"');"])
  if (process.platform!=='darwin') {
    const sqlite=execFileSync('which',['sqlite3'],{encoding:'utf8'}).trim()
    writeFileSync(join(home,'sqlite3'),'#!/bin/sh\nexec "'+sqlite+'" "$@"\n',{mode:0o755})
  }
  for(const {name,id} of rows){
    const dir=join(home,'.orca/bots',id)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'bot.json'),JSON.stringify({name,id}))
    writeFileSync(join(dir,'SOUL.md'),'owner')
  }
  const log=join(home,'calls')
  writeFileSync(join(home,'orca'),'#!'+process.execPath+'\n'+`
    const fs=require('node:fs'), log=${JSON.stringify(log)}, args=process.argv.slice(2)
    const first=!fs.existsSync(log)
    fs.appendFileSync(log,JSON.stringify(args)+'\\n')
    if(args[0]==='computer'){
      console.log(JSON.stringify({ok:false,error:{code:'screen_locked'}}))
      process.exit(1)
    }
    if(args[0]!=='bot'||args[1]!=='list')process.exit(3)
    if(fs.existsSync('switch')){
      const receipt='.factory/installs/orca.json'
      const record=JSON.parse(fs.readFileSync(receipt))
      record.orcaBotIds.spec='replacement'
      fs.writeFileSync(receipt,JSON.stringify(record))
    }
    console.log(JSON.stringify({ok:true,result:{bots:first?[]:${JSON.stringify(rows)}}}))
  `,{mode:0o755})
  const result=run(...args)
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).group.status,'ready')
  assert.equal(JSON.parse(result.stdout).group.reply.current,'approve')
  const bound=JSON.parse(readFileSync(join(cwd,'.factory/installs/orca.json')))
  assert.equal(bound.orcaBotIds.spec,'id-spec')
  assert.equal(bound.orcaBotIds.tech,'id-tech')
  assert.equal(readFileSync(join(home,'.orca/bots/id-spec/SOUL.md'),'utf8'),'owner')
  assert.equal(run('orca','--setup').status,0)
  const inspect=(...flags)=>spawnSync(process.execPath,[cli,'group',...flags],{cwd,env,encoding:'utf8',timeout:5000})
  const group=()=>inspect('--wait')
  writeFileSync(log,'')
  const ready=group()
  assert.equal(ready.status,0,ready.stderr)
  assert.equal(JSON.parse(ready.stdout).status,'ready')
  const groupPreview=JSON.parse(inspect('--dry-run').stdout)
  assert.equal(groupPreview.reply.expectedName,'Pay Coordinator')
  assert.equal(groupPreview.reply.status,'mismatch')
  const confirm=['--confirm',groupPreview.reply.confirmation]
  assert.equal(inspect('--dry-run',...confirm).status,2)
  assert.equal(inspect('--wait',...confirm).status,2)
  execFileSync('sqlite3',[db,"UPDATE bot_groups SET record=json_set(record,'$.revision',2)"])
  assert.match(inspect(...confirm).stderr,/预览已失效/)
  execFileSync('sqlite3',[db,"UPDATE bot_groups SET record=json_set(record,'$.members[0].botId','replacement')"])
  assert.match(group().stderr,/成员与绑定的岗位/)
  assert.doesNotMatch(readFileSync(log,'utf8'),/computer/)
  execFileSync('sqlite3',[db,'DELETE FROM bot_groups'])
  const pending=run('orca','--bots','--wait')
  assert.equal(pending.status,1,pending.stderr)
  assert.equal(JSON.parse(pending.stdout).group.status,'pending')
  if (process.platform==='darwin') {
    assert.equal(JSON.parse(pending.stdout).group.next,'factory group --wait')
    assert.match(pending.stderr,/屏幕已锁定/)
  }
  writeFileSync(join(cwd,'switch'),'')
  assert.match(group().stderr,/建群期间项目安装已变更/)
  assert.doesNotMatch(readFileSync(log,'utf8'),/create|offer|orchestration|agent|click|type-text/)
})
