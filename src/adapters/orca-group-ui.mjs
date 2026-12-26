import { spawnSync } from 'node:child_process'

// Orca desktop 1.4.321 exposes group creation to the owner in the Bots sidebar.
// Never focus by coordinates, send Return, edit a group, or retry a click.
const app = 'com.stablyai.orca'
const menu = /^(New bot or group|New bot, group chat or folder|新建 bot 或群组|新建 bot、群聊或文件夹|新 bot 或群組|新增 bot、群組聊天或資料夾)$/
const item = /^(New group( chat)?|新建群组|新建群聊|建立群組|新增群組聊天)$/
const title = /^(New group|新建群组|建立群組)$/
const submit = /^(Create|创建|建立)$/
const field = /^(Name|名称|名稱|Name your group|为你的群组命名|為群組命名)$/

function computer(...args) {
  const p = spawnSync('orca', ['computer', ...args, '--app', app, '--environment','local', '--no-screenshot', '--json'], {
    stdio: ['ignore','pipe','ignore'], encoding:'utf8', timeout:15000, maxBuffer:4 * 1024 * 1024
  })
  let response
  try { response = JSON.parse(p.stdout) } catch { /* never echo private UI text */ }
  if (response?.error?.code === 'screen_locked') throw Error('Orca 屏幕已锁定，请解锁后重试建群。')
  if (p.status !== 0 || !response?.ok) throw Error('Orca 界面操作未确认，请检查辅助功能权限及现有群组后重试。')
  return response.result?.snapshot
}

// macOS computer-use renders tab-indented "index role (traits) label, Value: …".
// A new complete snapshot precedes each action. Indexes never cross snapshots.
function controls(snapshot) {
  if (!snapshot?.treeText || snapshot.treeDiff || snapshot.truncation?.truncated) return []
  const lines = snapshot.treeText.split('\n')
  if (!lines[0].startsWith('App=' + app + ' ')) return []
  const result = []
  for (const line of lines) {
    const match = /^\t*(\d+) (button|pop up button|menu button|menu item|heading|text field|text entry area|check ?box) (?:\(([^)]*)\) )?(.+)$/.exec(line)
    if (!match) continue
    const [, index, role, traits, label] = match
    const [text, value] = label.split(', Secondary Actions: ')[0].split(', Placeholder: ')[0].split(', Value: ')
    result.push({index,role,text,value,disabled:traits?.includes('disabled')})
  }
  return result
}

function only(rows, matches) {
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

export function createGroupUI({name,bots}, run = computer) {
  if (run === computer && process.platform !== 'darwin') throw Error('自动建群目前需要 macOS Orca 桌面端。')
  if (!name?.trim() || name.length > 64 || bots.length !== 6 || !bots.every(b => b.name?.trim())) {
    throw Error('Orca 群名须在 64 个字符以内且需要六个岗位。')
  }
  let window = []
  function act(step, find, text) {
    // Re-read while Electron renders a new dialog or updates a checkbox.
    for (let i = 0; i < 4; i++) {
      const snapshot = run('get-app-state', ...window)
      const target = find(controls(snapshot))
      if (!target) continue
      const id = snapshot.window?.id
      if (!id || (window.length && String(id) !== window[1])) break
      window = ['--window-id',String(id)]
      run(...(text ? ['type-text','--text',text] : ['click']), ...window, '--element-index', target.index)
      return
    }
    throw Error('无法唯一核实 Orca 建群控件（' + step + '），已停止。请检查 Bots 侧栏、同名机器人和弹窗后重试。')
  }
  act('新建菜单', rows => only(rows, r => r.role.endsWith('button') && menu.test(r.text)))
  act('新建群组', rows => only(rows, r => r.role === 'menu item' && item.test(r.text)))
  act('群名', rows => dialog(rows,bots,undefined,0), name)
  for (let i = 0; i <= bots.length; i++) {
    act(i === bots.length ? '创建' : '成员 ' + (i+1), rows => dialog(rows,bots,name,i))
  }
}
