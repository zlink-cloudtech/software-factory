// The owner chooses the agent and clicks Create. This helper only opens the
// blank native form and fills its two fields, without posting a chat message.
import { spawnSync } from 'node:child_process'
import { computer, controls, only } from './orca-group-ui.mjs'

const menu = /^(New bot or group|New bot, group chat or folder|新建 bot 或群组|新建 bot、群聊或文件夹|新 bot 或群組|新增 bot、群組聊天或資料夾)$/
const newBot = /^(New bot|新建 bot|新 bot)$/
const blank = /^(Start from scratch|Blank bot|从头开始|從頭開始|空白 bot)$/
const field = /^(Name|名称|名稱)$/
const identity = /^(Identity|Purpose|身份|身分)$/
const host = /^(Host|Computer|电脑|主機)$/
const builtIn = ['This computer','This machine','This Mac','此电脑','这台电脑','本机','此電腦','這台電腦','本機']

function localLabels() {
  const env = { ...process.env }
  delete env.ORCA_ENVIRONMENT
  delete env.ORCA_PAIRING_CODE
  const p = spawnSync('orca',['host','list','--json'],{
    env, stdio:['ignore','pipe','ignore'], encoding:'utf8', timeout:10000
  })
  let hosts
  try { if (p.status === 0) hosts = JSON.parse(p.stdout).result.hosts } catch { /* no private diagnostics */ }
  const local = Array.isArray(hosts) && hosts.every(h => h?.kind) && only(hosts, h => h.kind === 'local')
  if (!local) throw Error('无法确认 Orca 本机，请手动新建机器人。')
  return [...builtIn,local.name,local.machineName].filter(name => name &&
    !hosts.some(h => h !== local && (h.name === name || h.machineName === name)))
}

const heading = rows => only(rows, r => r.role === 'heading' && newBot.test(r.text))

function form(rows, labels, name, purpose) {
  if (!heading(rows)) return
  const destination = only(rows, r => /^(combo box|pop up button|button|text field)$/.test(r.role) && host.test(r.text))
  const input = only(rows, r => r.role === 'text field' && field.test(r.text))
  const area = only(rows, r => /^text /.test(r.role) && identity.test(r.text))
  if (!destination || !labels.includes(destination.value) || !input || !area) return
  if ((input.value ?? '') !== name || (area.value ?? '') !== purpose) return
  return {input,area}
}

export function prepareBotUI({name,purpose}, run = computer) {
  if (run === computer && process.platform !== 'darwin') throw Error('辅助预填需要 macOS Orca 桌面端。')
  if (![name,purpose].every(s => typeof s === 'string' && s.trim() && !/[\p{Cc}\u2028\u2029]/u.test(s))) {
    throw Error('请提供单行机器人名称和身份。')
  }
  const labels = run === computer ? localLabels() : builtIn
  let window = []
  function read(step, find) {
    for (let i=0; i<4; i++) {
      const state = run('get-app-state', ...window)
      const id = state?.window?.id
      if (!id || (window.length && String(id) !== window[1])) break
      window = ['--window-id', String(id)]
      const target = find(controls(state))
      if (target) return target
    }
    throw Error('无法确认 Orca 新建机器人界面（' + step + '）。请检查本机选项和已填内容，或手动创建。')
  }
  function write(target, text) {
    const command = text ? ['type-text','--text',text] : ['click']
    run(...command, ...window, '--element-index', target.index)
  }
  write(read('Bots 菜单', rows => !heading(rows) && only(rows, r => r.role.endsWith('button') && menu.test(r.text))))
  write(read('新建机器人', rows => only(rows, r => r.role === 'menu item' && newBot.test(r.text))))
  const next = read('空白机器人', rows => {
    if (heading(rows) && rows.some(r => /^text /.test(r.role) && field.test(r.text))) return 'form'
    return only(rows, r => r.role === 'button' && blank.test(r.text))
  })
  if (next !== 'form') write(next)
  write(read('本机与空表单', rows => form(rows,labels,'','')).input, name)
  write(read('名称回读', rows => form(rows,labels,name,'')).area, purpose)
  read('身份回读', rows => form(rows,labels,name,purpose))
}
