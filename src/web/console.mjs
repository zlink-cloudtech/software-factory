import { actions, actionOf, modes, number, overview, recentTime, stages, timestamp } from './model.mjs'
import { $, connect, div, el, empty, field, glyph, icon, link, mount, projectName,
  read, scoped, small, span, status } from './ui.mjs'
import { createQueue, createDrawer } from './tickets.mjs'

const pages = { '/': '工厂总览', '/tickets': '工单管理', '/project': '项目信息', '/insights': '运行洞察' }
const route = location.pathname
const title = pages[route]
document.title = title + ' · 软件工厂'
$('page-title').textContent = title
document.querySelector('nav a[href="' + route + '"]').setAttribute('aria-current', 'page')
mount()
if (route === '/insights') {
  $('insights').hidden = false
  $('loading').hidden = true
}

const drawer = createDrawer()
const queue = route === '/tickets' ? createQueue(drawer.open) : null
$('help').onclick = () => $('guide').showModal()
$('dismiss').onclick = () => $('guide').close()

const motion = matchMedia('(prefers-reduced-motion: reduce)')
let paused = false
function toggleMotion() {
  $('motion').hidden = motion.matches
  $('motion').title = paused ? '播放动图' : '暂停动图'
  $('motion').setAttribute('aria-label', $('motion').title)
  $('motion').replaceChildren(icon(paused ? 'play' : 'pause'))
  $('overview').classList.toggle('paused', paused)
}
if (route === '/') {
  $('motion').onclick = () => { paused = !paused; toggleMotion() }
  motion.addEventListener('change', toggleMotion)
  toggleMotion()
}

function stat(name, total, symbol, color, state) {
  return link(scoped('/tickets', { state }), 'stat',
    glyph(symbol, color), div('', span('stat-label', name), div('value', number(total))), icon('right'))
}

function recentRow(data, t) {
  const name = t.projectId ? projectName(data, t.projectId) : ''
  const meta = [t.id, name].filter(Boolean).join(' · ')
  const when = el('time', '', recentTime(t.updatedAt, data.updatedAt))
  when.title = timestamp(t.updatedAt)
  const row = el('button', 'recent-item', div('summary', el('strong', 'truncate', t.title),
    span('truncate muted', meta)), status(t), when, icon('right'))
  row.title = t.title
  row.onclick = () => drawer.open(t)
  return row
}

function home(data, { stats, current, attention, missing, tone, title, text }) {
  $('overview').hidden = false
  $('overview').classList.toggle('working', stats.running > 0)
  $('factory-status').parentElement.className = tone
  $('factory-status').textContent = title
  $('factory-summary').textContent = text
  const active = current.filter(t => t.state === 'running')
  $('in-flight').hidden = !active.length
  $('capacity').href = scoped('/tickets', { state: 'running' })
  $('capacity').replaceChildren(data.projects ? '共 ' + active.length + ' 张' :
    '并发 ' + active.length + ' / ' + data.concurrency, icon('arrow'))
  $('running').replaceChildren(...active.slice(0, 3).map(t => {
    const name = t.projectId ? projectName(data, t.projectId) + ' · ' + t.id : t.id
    const row = el('button', 'active-row', span('truncate', t.title), small(name),
      span('active-stage', icon('pulse'), stages[t.stage]))
    row.title = t.title
    row.onclick = () => drawer.open(t)
    return row
  }))
  $('stats').replaceChildren(
    stat('当前工单', stats.total, 'layers', 'purple'),
    stat('执行中', stats.running, 'run', 'blue', 'running'),
    stat('待处理', attention.length, 'clock', 'amber', 'attention'),
    stat('已合入', stats.merged, 'check', 'green', 'merged')
  )
  const recent = $('recent')
  if (current.length) recent.replaceChildren(...current.slice(0, 5).map(t => recentRow(data, t)))
  else if (data.historyStats) recent.replaceChildren(empty('inbox', '暂无当前工单',
    link(scoped('/tickets', { history: 1 }), 'link', '查看历史记录', icon('arrow'))))
  else recent.replaceChildren(empty('inbox', '还没有工单', small('在项目根目录添加第一张工单'),
    el('code', '', 'factory add T-1 "标题" "验收条件"')))

  const rows = []
  for (const [state, [label, symbol, tone]] of Object.entries(actions)) {
    const count = attention.filter(t => actionOf(t) === state).length
    if (count) rows.push(link(scoped('/tickets', { state }), 'action',
      glyph(symbol, tone), span('', label), el('b', '', number(count)), icon('right')))
  }
  if (missing) rows.push(link('/project', 'action', glyph('book', 'amber'),
    span('', '知识库入口缺失'), el('b', '', data.knowledge.filter(k => k.required && !k.available).length), icon('right')))
  $('all-actions').href = scoped('/tickets', { state: 'attention' })
  $('all-actions').hidden = !attention.length
  $('actions').replaceChildren(...(rows.length ? rows : [empty('check', '暂无待处理事项')]))
}

function projectInfo(data) {
  const content = $('project-info')
  content.hidden = false
  if (data.projects) {
    content.replaceChildren(empty('folder', '在项目根目录查看配置', el('code', '', 'factory web --current')))
    return
  }
  const list = div('panel padded', el('h2', '', '知识库'))
  if (!data.knowledge.length) list.append(empty('book', '尚未配置知识库', small('在项目配置的 knowledge 中添加入口。')))
  for (const k of data.knowledge) {
    const label = { product: '产品知识库', architecture: '技术架构库', other: '其他资料' }[k.kind]
    list.append(div('resource', glyph('book', 'blue'), div('', el('b', '', label), el('code', '', k.entry)),
      small(k.required ? '必需' : '可选'), span('badge ' + (k.available ? 'green' : 'amber'), k.available ? '可访问' : '缺失')))
  }
  list.append(small('这里仅检查入口文件。查询资料请在项目根目录运行 '), el('code', '', 'factory context "查询词"'))
  content.replaceChildren(div('panel padded', el('h2', '', '执行配置'),
    field('项目', data.projectName), field('基线分支', data.baseBranch || '未配置'),
    field('团队', data.team), field('默认运行器', data.runner),
    field('并发占用', data.stats.running + ' / ' + data.concurrency),
    field('单次修复上限', data.maxRepairs + ' 轮'),
    field('交付方式', data.deliveryMode === 'pull-request' ? 'GitHub PR' : '本地快进'),
    field('合并策略', modes[data.mergeMode])), list)
}

function render(data) {
  const summary = overview(data)
  drawer.setData(data)
  $('todo-count').hidden = !summary.attention.length
  $('todo-count').textContent = number(summary.attention.length)
  $('project-link').hidden = !!data.projects
  if (data.projects) $('help-config').replaceChildren(
    el('h3', '', '查看项目配置和知识库'), el('code', '', 'factory web --current'))
  if (queue) queue.render(data)
  else if (route === '/') home(data, summary)
  else if (route === '/project') projectInfo(data)
}

connect({
  load: () => read(scoped('/api/console')),
  paint: render,
  afterRefresh: drawer.refresh,
  onDisconnect: drawer.disconnected
})
