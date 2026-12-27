import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { botMap, orcaTeam } from '../src/contract.mjs'
import { inspectRoster, offerRoster } from '../src/adapters/roster.mjs'

const team = { roles: { build: { description: '实现工单并自测。', prompt:'PRIVATE TASK' } } }
const instance = {name:'产品团队', prefix:'Product'}
function roster(value = instance) {
  return Object.values(botMap(team, undefined, orcaTeam(value)))
    .map((name, i) => ({ name, id: 'bot-' + i, paused: false, specialty:'PRIVATE SPECS' }))
}

function mock(t, bots, failAt) {
  const dir = mkdtempSync(join(tmpdir(), 'factory roster '))
  const before = process.env.PATH
  t.after(() => { process.env.PATH = before; rmSync(dir, {recursive:true,force:true}) })
  process.env.PATH = dir // real Orca cannot be selected
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({bots,failAt}))
  writeFileSync(join(dir, 'orca'), '#!' + process.execPath + '\n' + String.raw`
    const fs = require('node:fs')
    const {bots,failAt} = require('./scenario.json')
    const args = process.argv.slice(2)
    const log = __dirname + '/calls'
    if (fs.readFileSync(0,'utf8')) process.exit(2)
    fs.appendFileSync(log, JSON.stringify(args)+'\n')
    const n = fs.readFileSync(log,'utf8').trim().split('\n').length - 1
    if (n === failAt) {console.error('PRIVATE'); console.log('PRIVATE'); process.exit(3)}
    const result = args[1] === 'list' ? { bots, remoteBots:[{name:'Product Builder'}] } : {offerId:'PRIVATE'}
    console.log(JSON.stringify({ok:true, result}))
  `,{mode:0o755})
  return () => existsSync(join(dir,'calls'))
    ? readFileSync(join(dir,'calls'),'utf8').trim().split('\n').map(line=>JSON.parse(line)) : []
}

const list = ['bot','list','--environment','local','--json']
test('only seven distinct local IDs make the selected roster ready', t => {
  const log = mock(t,[...roster(),...roster({prefix:'Old'})])
  const result = offerRoster(team, instance)
  assert.equal(result.ready,true)
  assert.deepEqual(result.orcaTeam,instance)
  assert.equal(result.bots.length,7)
  assert.ok(result.bots.every(b => b.status === 'ready'))
  assert.deepEqual(result.offered,[])
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|Old/)
  assert.deepEqual(log(),[list])
})

test('old six-role IDs cannot authorize offers or claim an unpinned tech bot', t => {
  const rows = roster()
  const log = mock(t, rows)
  const expectedIds = Object.fromEntries(Object.keys(botMap()).map((role,i) => [role,rows[i].id]))
  delete expectedIds.tech
  assert.throws(() => offerRoster(team,instance,{expectedIds}), /旧六岗.*tech/)
  assert.deepEqual(log(), [])
})

test('partial, paused, duplicate-name and aliased rosters never lead to offers', t => {
  const rows = roster()
  rows.pop()
  rows[0].id = rows[1].id
  rows[2].paused = true
  rows.push({...rows[3],id:'other'})
  const log = mock(t,rows)
  const preview = offerRoster(team, instance, { dryRun:true })
  assert.equal(preview.ready,false)
  assert.deepEqual(preview.bots.map(b=>b.status),['duplicate','duplicate','paused','duplicate','ready','ready','missing'])
  assert.throws(()=>offerRoster(team,instance),/同名/)
  assert.deepEqual(log(),[list,list])
})

test('dry run inspects only, explicit requests offer one card per missing role without claiming approval', t => {
  const log = mock(t,[])
  const preview = offerRoster(team,undefined,{dryRun:true})
  assert.deepEqual(log(),[list])
  assert.equal(preview.agent,'dsh')
  assert.equal(preview.orcaTeam.prefix,'Factory')
  const result = offerRoster(team,undefined,{agent:'codex'})
  assert.deepEqual(result.offered,result.bots.map(bot=>bot.role))
  assert.equal(result.ready,false)
  assert.equal(log().length,2 + result.bots.length)
  for (const [i,args] of log().slice(2).entries()) {
    assert.deepEqual(args.slice(0,6),['bot','create','--offer','--name',result.bots[i].name,'--purpose'])
    assert.deepEqual(args.slice(7),['--agent','codex','--environment','local','--json'])
    assert.doesNotMatch(args[6], /PRIVATE/)
  }
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/)
})

test('ambiguous send failure stops immediately, without resending or exposing output', t => {
  const log = mock(t,[],2)
  assert.throws(()=>offerRoster(team,instance), e=>!e.message.includes('PRIVATE') && e.message.includes('未重试'))
  assert.equal(log().length,3)
  assert.ok(log()[1].includes('dsh'))
})

test('a history name differing only by case is rejected, never missing or ready', t => {
  const rows = roster()
  rows[0].name = rows[0].name.toLowerCase()
  const log = mock(t,rows)
  const preview = offerRoster(team, instance, { dryRun:true })
  assert.equal(preview.ready,false)
  assert.equal(preview.bots[0].status,'duplicate')
  assert.ok(preview.bots.slice(1).every(b=>b.status==='ready'))
  assert.ok(preview.bots.every(b=>b.status!=='missing'))
  assert.match(preview.message,/同名/)
  assert.throws(()=>offerRoster(team,instance),/同名/)
  assert.deepEqual(log(),[list,list])
})

test('list failure never means all missing bots', t => {
  const log = mock(t,[],0)
  assert.throws(()=>offerRoster(team,instance,{agent:'--noop'}),/agent/)
  assert.throws(()=>inspectRoster(team,instance),/无法读取/)
  assert.deepEqual(log(),[list])
})
