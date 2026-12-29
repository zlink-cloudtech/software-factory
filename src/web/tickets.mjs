import { actions, actionOf, historyLabel, kinds, kindName, matching, modes, roomStates,
  stages, states, timestamp } from './model.mjs'
import { $, button, div, el, empty, field, icon, params, projectName, read, scoped,
  select, small, span, status, pager } from './ui.mjs'

const pageSize = 15
const risk = {
  'explicit-human': '工单指定人工确认', 'unknown-lines': '二进制或行数未知', 'manual-mode': '项目要求人工确认',
  'human-path': '匹配人工复核路径', 'diff-limit': '变更行数超限'
}
const autoMergeLabels = {
  merged: '远端已合并，待本地同步', waiting: '等待 GitHub 检查',
  blocked: '合并条件未满足', unavailable: '暂时无法核验'
}
const scope = t => t.projectId || ''
const roomName = key => Object.hasOwn(roomStates, key) ? roomStates[key] : ''
const newest = t => t.state === 'running' && roomName(t.room)

function ticketRow(t, data, open) {
  const meta = [t.id, t.issueNumber && '#' + t.issueNumber, t.prNumber && 'PR #' + t.prNumber, kindName(t.kind)]
  if (t.projectId && !data.projectId) meta.push(projectName(data, t.projectId))
  const summary = div('summary', el('strong', 'truncate', t.title), span('truncate muted', meta.filter(Boolean).join(' · ')))
  if (t.history) summary.append(small(historyLabel(t.history)))
  if (newest(t)) summary.append(small('群派单 · ' + newest(t)))
  const row = el('button', 'ticket', summary, status(t),
    span('stage', t.state === t.stage ? '—' : stages[t.stage]), el('time', '', timestamp(t.updatedAt)), icon('right'))
  row.title = t.title
  row.onclick = () => open(t)
  return row
}

export function createQueue(open) {
  let data, history = params.get('history') === '1', page = 1
  const search = $('search')
  const extra = Object.keys(actions).filter(key => !Object.hasOwn(states, key))
  $('filters').append(select('filter', '筛选状态', [['全部状态', ''], ['待处理', 'attention'],
    ...extra.map(key => [actions[key][0], key]),
    ...Object.entries(states).map(([key, text]) => [text, key])]),
  select('kind', '筛选类型', [['全部类型', ''], ...Object.entries(kinds).map(([key, text]) => [text, key])]),
  select('sort', '排序方式', [['最近更新', ''], ['最早更新', 'oldest']], 'sort'))
  const filter = $('filter'), kind = $('kind'), sort = $('sort')
  filter.value = params.get('state') ?? ''
  const currentOnly = ['attention', ...extra]
  if (filter.selectedIndex < 0 || (history && currentOnly.includes(filter.value))) filter.value = ''
  const shortcuts = [['全部', ''], ['执行中', 'running'], ['待处理', 'attention'], ['已合入', 'merged']]
  for (const [name, key] of shortcuts) {
    const item = el('button', '', name)
    item.value = key
    item.onclick = () => { filter.value = key; change() }
    $('shortcuts').append(item)
  }

  function draw() {
    const rows = matching(data.tickets, { history, state: filter.value, search: search.value, kind: kind.value, sort: sort.value })
    const current = (data.currentStats ?? data.stats).total
    const past = data.historyStats?.total || 0
    $('current').querySelector('span').textContent = current
    $('history').querySelector('span').textContent = past
    $('current').setAttribute('aria-pressed', String(!history))
    $('history').setAttribute('aria-pressed', String(history))
    for (const option of filter.options) option.hidden = history && currentOnly.includes(option.value)
    for (const item of $('shortcuts').children) {
      item.hidden = history && item.value === 'attention'
      item.setAttribute('aria-pressed', String(item.value === filter.value))
    }
    $('history-note').hidden = !history || !past
    if (history && past) {
      const count = data.tickets.filter(t => t.history?.reason === 'verify').length
      $('history-note').textContent = '历史标注保留原始工单状态和执行记录。' + (count ? '其中 ' + count + ' 张待补验收。' : '')
    }
    page = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)))
    const visible = rows.slice((page - 1) * pageSize, page * pageSize)
    if (visible.length) {
      const labels = ['工单', '状态', '当前阶段', '更新时间'].map(text => span('', text))
      $('list').replaceChildren(div('ticket headings', ...labels), ...visible.map(t => ticketRow(t, data, open)))
    } else if (filter.value || search.value || kind.value) {
      $('list').replaceChildren(empty('search', '没有匹配的工单', button('link', '清空筛选', () => reset(history), '清空筛选')))
    } else {
      $('list').replaceChildren(empty('inbox', history ? '暂无历史记录' : '暂无当前工单',
        history ? null : past ? button('link', '查看历史记录', () => reset(true), '查看历史记录') :
          el('code', '', 'factory add T-1 "标题" "验收条件"')))
    }
    $('pagination').replaceChildren(pager(rows.length, page, pageSize, n => {
      page = n
      draw()
      window.scrollTo(0, 0)
    }))
  }

  function change() {
    page = 1
    const url = new URL(location.href)
    // Keep typed queries out of URLs, browser history and request logs.
    if (filter.value) url.searchParams.set('state', filter.value)
    else url.searchParams.delete('state')
    if (history) url.searchParams.set('history', '1')
    else url.searchParams.delete('history')
    window.history.replaceState(null, '', url)
    draw()
  }
  function reset(past) {
    history = past
    search.value = filter.value = kind.value = sort.value = ''
    change()
  }
  $('current').onclick = () => reset(false)
  $('history').onclick = () => reset(true)
  search.oninput = filter.onchange = kind.onchange = sort.onchange = change
  return { render(next) {
    data = next
    $('tickets').hidden = false
    draw()
  } }
}

function command(text) {
  const code = el('code', '', text)
  const copy = button('icon-btn', '复制到剪贴板', async () => {
    try {
      await navigator.clipboard.writeText(text)
      copy.replaceChildren(icon('mark'))
      copy.setAttribute('aria-label', '已复制')
      setTimeout(() => {
        copy.replaceChildren(icon('copy'))
        copy.setAttribute('aria-label', '复制到剪贴板')
      }, 1600)
    } catch {
      window.getSelection().selectAllChildren(code)
      copy.title = '已选中，请手动复制'
    }
  }, icon('copy'))
  return div('command', code, copy)
}

function guidance(t) {
  const notes = div('guidance')
  if (t.history) {
    notes.append(el('h3', '', historyLabel(t.history)), small('本机历史标注，保留原始状态与执行记录。'))
    return notes
  }
  if (t.blocker === 'protected-path') {
    notes.append(el('p', '', '改动涉及受保护路径，请核对项目的 protectedPaths 和本次差异。'))
  } else if (t.blocker === 'build-timeout') {
    notes.append(el('p', '', '实现阶段超时，请核对工作树和执行进程，再决定是否重试。'))
  } else if (t.state === 'held' || t.state === 'failed') {
    notes.append(el('p', '', '请在项目根目录检查这次执行的状态和工作树。'), command('factory status'))
  } else if (t.state === 'needs-clarification') {
    notes.append(el('p', '', '在项目根目录查看待答问题，核对问题编号，再替换编号和答案。'),
      command('factory spec show ' + t.id), command('factory spec answer ' + t.id + ' QUESTION_ID "你的答案"'))
  } else if (t.state === 'needs-human') {
    notes.append(el('p', '', '请核对候选差异和检查记录，填写理由后由本人在终端确认。'))
    if (t.merge?.head) {
      for (const action of ['approve', 'reject']) {
        notes.append(command('factory ' + action + ' ' + t.id + ' --head ' + t.merge.head + ' --reason "填写理由"'))
      }
      notes.append(small('批准后由运行器串行集成并复测。'))
    }
  } else if (t.state === 'pr-ready') {
    notes.append(el('p', '', '集成复测已通过。请操作员核对候选和目标仓库后，在项目根目录创建或复用 PR。基线变化时将重新复测。'),
      command('factory pr open ' + t.id))
  } else if (actionOf(t) === 'pr-check') {
    notes.append(el('p', '', '请在 GitHub 核对 PR 的检查结果、目标分支和合并状态。确认合并或关闭后，再同步本地记录。'))
  } else if (t.state === 'pr-open') {
    notes.append(el('p', '', '请操作员确认 GitHub 已合并，先同步本地基线，再在项目根目录执行以下命令。核验通过才解除依赖。若 PR 已关闭未合并，同一命令会同步为已拒绝。'),
      command('factory pr sync ' + t.id))
  }
  if (!notes.childElementCount) return null
  notes.prepend(el('h3', '', '下一步'))
  return notes
}

function decision(t) {
  const { mode, head, reasons, queuedAt, decision } = t.merge
  const box = div('detail-section', el('h3', '', '合并信息'), field('合并策略', modes[mode]))
  if (reasons.length) box.append(field('转人工原因', reasons.map(r => risk[r]).join('、')))
  const advice = t.approvalAdvice
  const adviceTitle = advice?.provider === 'systemOne' ? 'System One 建议' :
    advice?.provider === 'decisionsApi' ? 'Decisions API 建议' : '模型建议'
  if (advice?.status === 'ok') {
    const p = advice.probability.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 2 })
    box.append(field(adviceTitle, '需追加专家复核的概率 ' + p), small('仅供人工参考，不改变审批或合并状态。'))
  } else if (advice?.status === 'unavailable') box.append(field(adviceTitle, '暂不可用，仍可人工核查'))
  if (queuedAt) box.append(field('入队时间', timestamp(queuedAt)))
  if (decision) box.append(field('人工决定', (decision.action === 'approve' ? '批准' : '拒绝') + ' · ' + timestamp(decision.at)))
  if (head) box.append(small('候选提交'), command(head))
  return box
}

function timeline(t) {
  const log = el('ol', 'timeline')
  const section = div('detail-section', el('h3', '', '执行记录', small('本次尝试 · ' + t.events.length + ' 条')), log)
  for (const e of t.events.toReversed()) {
    const room = roomName(e.room)
    const label = span('', stages[e.stage], e.round || room ? ' · 第 ' + (e.round + 1) + ' 轮' : '')
    if (room) label.append(el('br'), small('群派单 · ' + room))
    log.append(el('li', 'row', label, el('time', '', timestamp(e.at))))
  }
  if (!t.events.length) section.append(small('暂无执行记录'))
  if (t.events.some(e => roomName(e.room))) section.append(small('已回执表示岗位已回复，工单结果以当前状态为准。'))
  return section
}

function detail(t, data, open, dependencies) {
  const info = div('detail-info', div('row', el('code', '', t.id), status(t)), el('h2', '', t.title))
  if (t.projectId) info.append(field('项目', projectName(data, t.projectId)))
  info.append(field('类型', kindName(t.kind)))
  if (t.stage !== t.state) info.append(field('当前阶段', stages[t.stage]))
  info.append(field('尝试次数 / 修复轮次', t.attempt + ' / ' + t.round))
  if (t.dependsOn.length) {
    const links = span('dependencies')
    for (const [index, id] of t.dependsOn.entries()) {
      const dep = dependencies[index]
      links.append(dep ? button('link', '查看前置工单 ' + id, () => open(dep),
        id + ' · ' + states[dep.state]) : span('', id))
    }
    info.append(field('前置工单', links))
  } else info.append(field('前置工单', '无'))
  if (t.issueNumber) info.append(field('Issue', '#' + t.issueNumber))
  if (t.prNumber) info.append(field('GitHub PR', '#' + t.prNumber))
  if (t.state === 'rejected' && t.prNumber) info.append(field('PR 结果', '关闭未合并'))
  if (t.autoMerge) info.append(field('自动合并', autoMergeLabels[t.autoMerge]))
  if (t.review || t.approval) info.append(field('历史评审 / 机器人审批', (t.review || '—') + ' / ' + (t.approval || '—')))
  if (t.needsHuman) info.append(field('工单要求', '必须人工确认'))
  return div('detail-body', info, guidance(t), t.merge ? decision(t) : null, timeline(t))
}

export function createDrawer() {
  const dialog = $('drawer'), body = $('details')
  let data, selected, pending, previous
  $('close').onclick = () => dialog.close()
  dialog.onclose = () => {
    pending?.abort()
    pending = selected = previous = null
    body.replaceChildren()
  }

  async function refresh() {
    if (!selected || pending) return
    const controller = pending = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
    try {
      const t = await read(scoped('/api/ticket', { id: selected.id, project: scope(selected) }), signal)
      if (controller !== pending) return
      const dependencies = t.dependsOn.map(id => data.tickets.find(row => row.id === id && scope(row) === scope(t)))
      const key = JSON.stringify([t, dependencies.map(dep => dep?.state)])
      if (key !== previous) {
        const scroll = body.scrollTop
        body.replaceChildren(detail(t, data, open, dependencies))
        body.scrollTop = scroll
        previous = key
      }
    } catch {
      if (controller !== pending) return
      previous = null
      body.replaceChildren(empty('alert', '暂时无法读取这张工单', button('link', '重试', refresh, '重试')))
    } finally {
      if (controller === pending) pending = null
    }
  }

  function open(t) {
    pending?.abort()
    previous = pending = null
    selected = t
    body.replaceChildren(div('empty', '正在读取工单…'))
    if (!dialog.open) dialog.showModal()
    refresh()
  }
  // The modal covers the page warning. Remove stale next-step commands here too.
  function disconnected(retry) {
    if (!selected) return
    pending?.abort()
    pending = previous = null
    body.replaceChildren(empty('alert', '连接中断，请重新读取工单', button('link', '重新连接', retry, '重试')))
  }
  return { open, refresh, disconnected, setData(next) { data = next } }
}
