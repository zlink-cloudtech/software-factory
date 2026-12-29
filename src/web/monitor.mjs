import { duration, number, percent, stageSummary, stages, states, timestamp } from './model.mjs'
import { $, badge, connect, div, el, empty, glyph, icon, link, mount, pager, params,
  projectName, read, scoped, select, small, span } from './ui.mjs'

const ranges = { 24: '24 小时', 48: '48 小时', 168: '7 天', 720: '30 天' }
const hours = Object.hasOwn(ranges, params.get('hours')) ? params.get('hours') : '48'
const currentLabel = '近 ' + ranges[hours], previousLabel = '上 ' + ranges[hours]
const titles = {
  stages: '阶段表现', tickets: '工单状态', dispatch: '群派单'
}
const roles = { spec: '规格', tech: '技术', build: '开发', review: '评审', repair: '修复', approve: '历史审批' }
const outcomes = { answered: ['已回执', 'green'], failed: ['失败', 'red'], unknown: ['结果未知', 'amber'] }
const usage = { inputTokens: '输入 Token', outputTokens: '输出 Token', cachedInputTokens: '缓存输入', steps: '步骤' }

let data, selectedStage, view, history = false, currentPage = 1, dispatchRequest
mount()
$('range').append(select('hours', '统计时段', Object.entries(ranges).map(([key, label]) => ['近 ' + label, key]), 'clock'))
$('hours').value = hours
$('hours').onchange = () => location.assign(scoped('/monitor', { hours: $('hours').value }) + location.hash)

function stat(title, symbol, tone, value, comparison) {
  return div('stat', div('row', span('muted', title), glyph(symbol, tone)),
    div('value', value), small(comparison))
}

function cardRow(before, after, definitions) {
  return div('stats', ...definitions.map(([key, title, symbol, tone, format = number]) =>
    stat(title, symbol, tone, format(after[key]), previousLabel + '　' + format(before[key]))))
}

function table(headers, rows) {
  const header = el('tr', '', ...headers.map(name => el('th', '', name)))
  return el('table', '', el('thead', '', header), el('tbody', '',
    ...rows.map(row => el('tr', '', ...row.map((cell, i) => el(i ? 'td' : 'th', '', cell))))))
}

function breakdown(key, a, b, room) {
  const basic = room ? [
    ['samples', '派单总数'], ['answered', '已回执'], ['failures', '失败'], ['unknown', '结果未知'], ['timed', '计时样本']
  ] : [['samples', '执行次数'], ['failures', '失败次数']]
  const rows = [...basic, ['durationMs', '累计耗时', duration], ['p95Ms', 'P95 耗时', duration]]
    .map(([name, label, format = number]) => [label, format(a?.[name]), format(b?.[name])])
  if (!room) {
    for (const [name, label] of Object.entries(usage)) {
      function recorded(m) {
        const u = m?.usage[name]
        if (!u?.coverage) return '—'
        if (u.coverage === m.samples) return number(u.total)
        return div('usage', number(u.total), small('已记录 ' + u.coverage + '/' + m.samples))
      }
      rows.push([label, recorded(a), recorded(b)])
    }
  }
  const heading = key ? stages[key] : '全部派单'
  return div('panel breakdown', div('row panel-title', el('h2', '', heading), small('两期对比')),
    table(['指标', currentLabel, previousLabel], rows),
    el('p', 'note', room ? '回执只说明岗位已回复，工单结果以当前状态为准。' :
      'P95 表示 95% 的样本耗时不超过该值。用量只统计有记录的样本。'))
}

function bars(value, peak, cls) {
  const bar = el('progress', cls)
  bar.max = peak || 1
  bar.value = value ?? 0
  bar.setAttribute('aria-hidden', 'true')
  return div('bar', bar, span('', duration(value)))
}

function stagePanels({ current, previous }, room) {
  const keys = [...new Set([...Object.keys(current.stages), ...Object.keys(previous.stages)])]
  const total = key => current.stages[key]?.durationMs || 0
  keys.sort((a, b) => total(b) - total(a))
  if (!keys.length) return div('panel', empty('chart', room ? '暂无派单指标' : '暂无阶段指标',
    small('所选时段和上一时段均无有效样本。')))
  if (!keys.includes(selectedStage)) selectedStage = room ? '' : keys[0]
  if (room) keys.unshift('')
  const periods = key => key ? [current.stages[key], previous.stages[key]] : [current, previous]
  const peak = Math.max(...keys.flatMap(key => periods(key).map(m => m?.durationMs || 0)))
  const legend = div('legend inline', span('now', currentLabel), span('then', previousLabel))
  const chart = div('panel chart', div('row panel-title', el('h2', '', room ? '派单耗时' : '阶段累计耗时'), legend))
  const group = div('chart-rows')
  const box = div('monitor-grid', chart)
  function choose(key) {
    selectedStage = key
    for (const b of group.children) b.setAttribute('aria-pressed', String(b.value === key))
    box.querySelector('.breakdown')?.remove()
    box.append(breakdown(key, ...periods(key), room))
  }
  for (const key of keys) {
    const [a, b] = periods(key)
    const item = el('button', 'chart-row', span('', key ? stages[key] : '全部派单'),
      div('pair', bars(a?.durationMs, peak, 'now'), bars(b?.durationMs, peak, 'then')), icon('right'))
    item.value = key
    item.setAttribute('aria-label', [key ? stages[key] : '全部派单', currentLabel, duration(a?.durationMs),
      previousLabel, duration(b?.durationMs), '查看明细'].join(' '))
    item.onclick = () => {
      choose(key)
      if (matchMedia('(max-width: 850px)').matches) box.lastElementChild.scrollIntoView({ block: 'start' })
    }
    group.append(item)
  }
  chart.append(group)
  choose(selectedStage)
  return box
}

function stagesPage() {
  const { current, previous } = data.metrics
  const cards = cardRow(stageSummary(previous), stageSummary(current), [
    ['samples', '阶段执行次数', 'layers', 'blue'],
    ['success', '执行成功率', 'check', 'green', percent],
    ['failures', '失败次数', 'alert', 'red'],
    ['durationMs', '累计耗时', 'timer', 'purple', duration]
  ])
  return [cards, stagePanels(data.metrics, false), el('p', 'note',
    '按阶段统计所有执行尝试，包含历史工单。选择阶段查看次数、耗时和用量。')]
}

function ticketPage() {
  const current = data.currentStats ?? data.stats
  if (!data.historyStats) history = false
  const s = history ? data.historyStats : current
  const toggle = div('segments')
  if (data.historyStats) {
    for (const [isHistory, text] of [[false, '当前工单'], [true, '历史记录']]) {
      const option = el('button', '', text)
      option.setAttribute('aria-pressed', String(history === isHistory))
      option.onclick = () => { history = isHistory; draw() }
      toggle.append(option)
    }
  }
  const cards = div('stats',
    stat(history ? '历史工单' : '当前工单', 'tickets', 'blue', number(s.total), '全部记录 ' + number(data.stats.total)),
    stat('独立评审', 'userCheck', 'purple', number(s.reviews), '修复 ' + number(s.repairs) + ' 次'),
    stat('无需修复便合入', 'check', 'green', number(s.firstPass), '合入 ' + number(s.merged) + ' 张'),
    stat('已拒绝', 'shield', 'red', number(s.rejected), '历史机器人拦截 ' + number(s.approvalHolds) + ' 张'))
  const bars = div('distribution')
  for (const [state, label] of Object.entries(states).sort(([a], [b]) => s[b] - s[a])) {
    if (!s[state]) continue
    const bar = el('progress', state)
    bar.max = s.total
    bar.value = s[state]
    bar.setAttribute('aria-hidden', 'true')
    bars.append(link(scoped('/tickets', { state, history: history ? 1 : '' }), 'distribution-row',
      badge(label, state), bar, el('b', '', number(s[state])), small(percent(s[state] / s.total)), icon('right')))
  }
  if (!s.total) bars.append(empty('inbox', '暂无工单'))
  const distribution = div('panel', div('row panel-title', el('h2', '', '状态分布'),
    link(scoped('/tickets', { history: history ? 1 : '' }), 'link', '工单管理', icon('arrow'))), bars)
  return [div('row', small('按每张工单的当前尝试统计'), data.historyStats ? toggle : null), cards, distribution,
    el('p', 'note', '跨尝试复盘可在项目根目录运行 ', el('code', '', 'factory retro --write'))]
}

function dispatchPage() {
  const cards = cardRow(data.roomStats.previous, data.roomStats.current, [
    ['samples', '派单总数', 'message', 'blue'], ['answered', '已回执', 'check', 'green'],
    ['failures', '失败', 'alert', 'red'], ['unknown', '结果未知', 'help', 'amber']
  ])
  const records = div('panel records', div('row panel-title', el('h2', '', '原生群派单'), small('全部时间')))
  const list = div('dispatch-list')
  list.id = 'dispatch-list'
  records.append(list)
  return [cards, stagePanels(data.roomStats, true), records]
}

async function dispatches() {
  const list = $('dispatch-list')
  if (!list || dispatchRequest) return
  const controller = dispatchRequest = new AbortController()
  try {
    const res = await read(scoped('/api/dispatches', { page: currentPage }),
      AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
    if (controller !== dispatchRequest) return
    if (currentPage > 1 && !res.rows.length) {
      currentPage = 1
      dispatchRequest = null
      return dispatches()
    }
    if (!res.rows.length) { list.replaceChildren(empty('message', '暂无群派单记录')); return }
    const rows = res.rows.map(r => {
      const summary = div('record-name', el('strong', '', r.ticket + ' · ' + stages[r.phase]))
      if (r.projectId) summary.append(small(projectName(data, r.projectId)))
      return div('record', summary, span('', roles[r.role] + '岗 · 第 ' + r.attempt + ' 次尝试 · 第 ' +
        (r.round + 1) + ' 轮'), badge(...outcomes[r.state]), span('', duration(r.durationMs)), small(timestamp(r.at)))
    })
    list.replaceChildren(...rows, pager(res.total, currentPage, res.size, page => {
      currentPage = page
      dispatches()
      list.scrollIntoView({ block: 'start' })
    }))
  } catch {
    if (!controller.signal.aborted) list.replaceChildren(empty('alert', '派单记录暂不可用'))
  } finally {
    if (controller === dispatchRequest) dispatchRequest = null
  }
}

let probeAt = 0
async function telemetry() {
  if (!data.telemetryEnabled || Date.now() < probeAt) return
  probeAt = Date.now() + 60000
  try {
    const { samples } = await read('/api/telemetry')
    $('telemetry').replaceChildren(icon('pulse'), el('b', '', 'Prometheus'), span('', '后端全部项目 · 近 48 小时 ' + number(samples) + ' 次阶段执行'))
    $('telemetry').hidden = false
  } catch (error) {
    $('telemetry').hidden = true
    if (error.status === 404) probeAt = Infinity
  }
}

function draw() {
  if (!data) return
  const next = location.hash.slice(1)
  view = Object.hasOwn(titles, next) ? next : 'stages'
  document.title = titles[view] + ' · 工厂监控'
  $('tabs').hidden = false
  for (const item of $('tabs').children) {
    if (item.hash === '#' + view) item.setAttribute('aria-current', 'page')
    else item.removeAttribute('aria-current')
  }
  $('range').hidden = view === 'tickets'
  dispatchRequest?.abort()
  dispatchRequest = null
  const panels = view === 'tickets' ? ticketPage() : view === 'dispatch' ? dispatchPage() : stagesPage()
  $('dashboard').replaceChildren(...panels)
}

window.addEventListener('hashchange', () => {
  selectedStage = null
  draw()
  dispatches()
})
connect({
  seconds: 15,
  load: () => read(scoped('/api/monitor', { hours })),
  paint(next) { data = next; draw() },
  afterRefresh() { telemetry(); dispatches() }
})
