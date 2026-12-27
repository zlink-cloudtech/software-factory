import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareBotUI } from '../src/adapters/orca-bot-ui.mjs'

const bot = {name:'Test Builder',purpose:'按工单开发并验证。'}

function fixture(change = () => {}) {
  const calls = []
  const run = (action,...args) => {
    if (action !== 'get-app-state') {
      calls.push([action,...args])
      return
    }
    const stage = calls.length
    const rows = stage===0 ? ['button New bot or group'] : stage===1 ? ['menu item New bot'] :
      stage===2 ? ['heading Bot templates','button Blank bot'] : [
        'heading New bot', 'combo box Host, Value: This computer',
        'text field (settable) Name' + (stage>=4 ? ', Value: ' + bot.name : '') + ', Placeholder: Name',
        'text area Identity' + (stage>=5 ? ', Value: ' + bot.purpose : ''),
        'button Create'
      ]
    const window = {id:23}
    change(rows,stage,window)
    return {window,treeText:'App=com.stablyai.orca (pid 10)\n'+rows.map((r,i)=>'\t'+(stage*10+i)+' '+r).join('\n')}
  }
  return {calls,run}
}

test('prepare a blank local bot, read back both fields and never press Create', () => {
  const {calls,run} = fixture()
  prepareBotUI(bot,run)
  assert.deepEqual(calls.map(c=>[c[0],c.at(-1)]),[
    ['click','0'],['click','10'],['click','21'],['type-text','32'],['type-text','43']
  ])
  assert.ok(calls.every(c=>c.includes('--window-id') && c.includes('23')))
  assert.equal(calls[3][2],bot.name)
  assert.equal(calls[4][2],bot.purpose)
})

test('refuse unclear destinations, nonempty fields, changed windows, and repeated clicks', () => {
  for (const alter of [
    rows=>{ rows[1]='combo box Host, Value: Another computer' },
    rows=>{ rows.splice(1,1) },
    rows=>{ rows[2]='text field Name, Value: Existing' },
    rows=>{ rows[2]='text field Name, Placeholder: Name, Value: Existing' },
    rows=>{ rows[3]='text entry area Identity, Value: Existing' },
    rows=>{ rows.push(rows[2]) },
    (rows,win)=>{ win.id=2 }
  ]) {
    const {calls,run} = fixture((rows,stage,win)=>{if(stage===3) alter(rows,win)})
    assert.throws(()=>prepareBotUI(bot,run),/本机/)
    assert.equal(calls.length,3)
  }
})

test('lost updates stop before any next write or submission', () => {
  for (const stage of [4,5]) {
    const {calls,run} = fixture((rows,s)=>{ if(s===stage) rows[stage-2] = rows[stage-2].replace('Value: ', 'Value: modified ') })
    assert.throws(()=>prepareBotUI(bot,run),/回读/)
    assert.equal(calls.length,stage)
  }
  assert.throws(()=>prepareBotUI(bot,()=>{throw Error('screen_locked')}),/screen_locked/)
  assert.throws(()=>prepareBotUI({...bot,purpose:'\n'},()=>{}),/单行/)
})
