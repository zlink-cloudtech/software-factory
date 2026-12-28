import { ORCA_ROLES } from '../contract.mjs'
import { withoutApprovalKeys } from '../approval.mjs'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

// Orca desktop 1.4.321 exposes group creation to the owner in the Bots sidebar.
// Never focus by coordinates, send Return, edit membership, or retry a click.
const app = 'com.stablyai.orca'
const menu = /^(New bot or group|New bot, group chat or folder|新建 bot 或群组|新建 bot、群聊或文件夹|新 bot 或群組|新增 bot、群組聊天或資料夾)$/
const item = /^(New group( chat)?|新建群组|新建群聊|建立群組|新增群組聊天)$/
const title = /^(New group|新建群组|建立群組)$/
const submit = /^(Create|创建|建立)$/
const field = /^(Name|名称|名稱|Name your group|为你的群组命名|為群組命名)$/

export function computer(...args) {
  const p = spawnSync('orca', ['computer', ...args, '--app', app, '--environment','local', '--no-screenshot', '--json'], {
    env: withoutApprovalKeys(process.env),
    stdio: ['ignore','pipe','ignore'], encoding:'utf8', timeout:15000, maxBuffer:4 * 1024 * 1024
  })
  let response
  try { response = JSON.parse(p.stdout) } catch { /* never echo private UI text */ }
  if (response?.error?.code === 'screen_locked') {
    throw Object.assign(Error('Orca 屏幕已锁定，请解锁后核对原生群。'), {code:'screen_locked'})
  }
  if (response?.error?.code === 'background_unavailable') throw Error('Orca 需要前台操作。请在目标群手动选择回复人，或核对预览后由机主显式添加 --foreground。')
  if (p.status !== 0 || !response?.ok) throw Error('Orca 界面操作未确认，请检查辅助功能权限及现有群组后重试。')
  return response.result?.snapshot
}

// Poll a read-only probe outside the desktop lock. Never catch (or retry)
// creation failures, even if a click was interrupted by a second screen lock.
export async function waitForGroup(sync, {
  run = computer, wait = () => delay(10000), log = console.error
} = {}) {
  let notified = false
  for (;;) {
    const result = sync(true)
    if (result.status === 'ready') return result
    if (result.status !== 'missing') throw Error('无法确认原生群状态，已停止建群。')
    if (run === computer && process.platform !== 'darwin') throw Error('自动建群目前需要 macOS Orca 桌面端。')
    try {
      run('get-app-state')
      break
    } catch (error) {
      if (error.code !== 'screen_locked') throw error
      if (!notified) log('Orca 屏幕已锁定，等待解锁后核验并创建 ' + result.name + '。Ctrl+C 可停止等待。')
      notified = true
      await wait()
    }
  }
  return sync(false)
}

// macOS computer-use renders tab-indented "index role (traits) label, Value: …".
// A new complete snapshot precedes each action. Indexes never cross snapshots.
export function controls(snapshot) {
  if (!snapshot?.treeText || snapshot.treeDiff || snapshot.truncation?.truncated) return []
  const lines = snapshot.treeText.split('\n')
  if (!lines[0].startsWith('App=' + app + ' ')) return []
  const result = []
  for (const line of lines) {
    const match = /^\t*(\d+) (button|pop up button|menu button|menu item radio|menu item|radio button|heading|text field|text entry area|text area|combo box|check ?box)(?= |$) ?(?:\(([^)]*)\) ?)?(.*)$/.exec(line)
    if (!match) continue
    const [, index, role, traits, label] = match
    const text = label.split(/, (?:Secondary Actions|Placeholder|Value): /,1)[0]
    const value = label.match(/, Value: (.*?)(?=, (?:Secondary Actions|Placeholder): |$)/)?.[1]
    result.push({index,role,text,value,disabled:traits?.includes('disabled')})
  }
  return result
}

export function only(rows, matches) {
  const found = rows.filter(matches)
  return found.length === 1 && !found[0].disabled ? found[0] : null
}

function dialog(rows, bots, name, count) {
  if (!only(rows, r => r.role === 'heading' && title.test(r.text))) return
  const input = only(rows, r => /^text /.test(r.role) && field.test(r.text))
  if (!input || input.value !== name) return
  const boxes = rows.filter(r => /^check/.test(r.role))
  // Orca may append a purpose to the accessible name. Reject any ambiguity,
  // including a second machine advertising a bot with the same name.
  const choices = bots.map(bot => only(boxes, r => r.text === bot.name || r.text.startsWith(bot.name + ' ')))
  if (new Set(choices).size !== bots.length ||
      choices.some((r,i) => !r || r.value !== (i < count ? '1' : '0')) ||
      boxes.filter(r => r.value === '1').length !== count) return
  if (!name) return input
  return choices[count] ?? only(rows, r => r.role === 'button' && submit.test(r.text))
}

function actions(run, foreground) {
  let window = []
  return (step, find, text, check) => {
    // Re-read while Electron renders a new dialog or updates a checkbox.
    for (let i = 0; i < 4; i++) {
      const snapshot = run('get-app-state', ...window)
      const target = find(controls(snapshot))
      if (!target) continue
      const id = snapshot.window?.id
      if (!id || (window.length && String(id) !== window[1])) break
      window = ['--window-id',String(id)]
      check?.()
      run(...(text ? ['type-text','--text',text] : ['click']), ...window, '--element-index', target.index, ...(foreground ? ['--restore-window'] : []))
      return
    }
    throw Error('无法唯一核实 Orca 群控件（' + step + '），已停止。请检查 Bots 侧栏、当前群和弹窗后重试。')
  }
}

export function createGroupUI({name,bots,beforeSubmit,foreground}, run = computer) {
  if (run === computer && process.platform !== 'darwin') throw Error('自动建群目前需要 macOS Orca 桌面端。')
  if (!name?.trim() || name.length > 64 || bots.length !== ORCA_ROLES.length || !bots.every(b => b.name?.trim())) {
    throw Error('Orca 群名须在 64 个字符以内且需要全部岗位。')
  }
  // Orca initially replies through the first selected local member. Verify
  // the persisted bot ID separately in case the desktop reorders members.
  bots = ORCA_ROLES.map(role => only(bots, b => b.role === role))
  if (bots.includes(null)) throw Error('无法核实 Orca 建群岗位。')
  const act = actions(run,foreground)
  act('新建菜单', rows => only(rows, r => r.role.endsWith('button') && menu.test(r.text)))
  act('新建群组', rows => only(rows, r => r.role === 'menu item' && item.test(r.text)))
  act('群名', rows => dialog(rows,bots,undefined,0), name)
  for (let i = 0; i < bots.length; i++) {
    act('成员 ' + (i+1), rows => dialog(rows,bots,name,i))
  }
  beforeSubmit?.()
  act('创建', rows => dialog(rows,bots,name,bots.length))
}

const all = ['All bots','所有 bots']
const mentions = ['Only when mentioned','仅在被提及时','僅在被提及時']

// Requires the target room in the foreground. The caller checks that the
// roster identifies exactly one room before opening this native menu, then
// verifies the preview revision and bound IDs again before the only write.
export function setCoordinatorUI({bots,current,beforeSubmit,foreground}, run = computer) {
  if (run === computer && process.platform !== 'darwin') throw Error('自动校准目前需要 macOS Orca 桌面端。')
  const target = only(bots, b => b.role === 'coordinator')
  const labels = current === 'all' ? all : current === 'mentions' ? mentions : [only(bots,b => b.role === current)?.name]
  if (typeof beforeSubmit !== 'function' || !target || current === 'coordinator' || !labels[0] ||
      bots.length !== ORCA_ROLES.length || new Set(bots.map(b => b.name)).size !== bots.length) {
    throw Error('无法确认 Orca 当前群和回复人。')
  }
  const act = actions(run,foreground)
  const button = rows => only(rows, r => r.role.endsWith('button') && labels.some(label =>
    ['Replies: ', '回复：', '回覆：'].some(prefix => r.text === prefix + label)))
  const item = r => ['menu item','menu item radio','radio button'].includes(r.role)
  act('当前群的回复菜单', rows => !rows.some(item) && button(rows))
  act('本队 Coordinator', rows => {
    const menu = rows.filter(item)
    if (menu.length !== bots.length + 2 || !only(menu,r => all.includes(r.text)) ||
        !only(menu,r => mentions.includes(r.text)) ||
        !bots.every(b => only(menu,r => r.text === b.name))) return
    return only(menu,r => r.text === target.name)
  }, undefined, beforeSubmit)
}
