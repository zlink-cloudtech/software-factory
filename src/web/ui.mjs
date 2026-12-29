import { time, states, actions, actionOf } from './model.mjs'

export const $ = id => document.getElementById(id)
export const params = new URLSearchParams(location.search)
export const project = params.get('project') || ''

const paths = {
  overview: 'M3 4Q3 3 4 3H9Q10 3 10 4V10H3ZM14 3H20Q21 3 21 4V10H14ZM3 14H10V21H4Q3 21 3 20ZM14 14H21V20Q21 21 20 21H14Z',
  tickets: 'M7 4H5Q3 4 3 6V19Q3 21 5 21H17Q19 21 19 19V17M9 3H20Q21 3 21 4V15Q21 16 20 16H9Q8 16 8 15V4Q8 3 9 3ZM11.5 7H17.5M11.5 11H15',
  monitor: 'M5 3H19Q22 3 22 6V15Q22 18 19 18H5Q2 18 2 15V6Q2 3 5 3ZM8 21H16M12 18V21M5 11H8L10 7L13 14L16 9L17 11H19',
  bulb: 'M9 17C9 14 5 14 5 9A7 7 0 1 1 19 9C19 14 15 14 15 17ZM10 21H14M12 17V11M10 9L12 11L14 9',
  book: 'M12 6Q7 2 2 5V19Q7 16 12 20Q17 16 22 19V5Q17 2 12 6V20',
  external: 'M6 18L18 6M7 6H18V17',
  folder: 'M3 6Q3 4 5 4H10L13 7H19Q21 7 21 9V18Q21 20 19 20H5Q3 20 3 18ZM3 10H21',
  down: 'M6 9L12 15L18 9', right: 'M9 6L15 12L9 18', left: 'M15 6L9 12L15 18',
  arrow: 'M4 12H20M14 6L20 12L14 18', back: 'M20 12H4M10 6L4 12L10 18',
  sync: 'M20 5V10H15M20 10A8 8 0 0 0 5 7M4 19V14H9M4 14A8 8 0 0 0 19 17',
  clock: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12M12 7V12L15 14',
  pulse: 'M2 12H7L10 4L14 20L17 12H22',
  run: 'M12 3A9 9 0 1 0 21 12M16 4L16.1 4.1M19 7L19.1 7.1M10 8.5L15 12L10 15.5Z',
  pause: 'M9 6V18M15 6V18', play: 'M7 5L19 12L7 19Z',
  check: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12M8 12L11 15L16 9',
  mark: 'M4 12L10 18L20 6',
  inbox: 'M3 13L6 5H18L21 13V18Q21 20 19 20H5Q3 20 3 18ZM3 13H8L10 16H14L16 13H21',
  layers: 'M2 7L12 2L22 7L12 12ZM2 12L12 17L22 12M2 17L12 22L22 17',
  alert: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12M12 7V13M12 16.5V16.6',
  userCheck: 'M4 8A4 4 0 1 1 12 8A4 4 0 1 1 4 8M2 20V19Q2 15 7 15H10Q14 15 14 19V20M15 10L17.5 12.5L22 8',
  message: 'M6 4H18Q21 4 21 7V15Q21 18 18 18H10L5 21V18Q3 18 3 15V7Q3 4 6 4ZM8 9H16M8 13H12',
  shield: 'M12 2L20 5V11Q20 18 12 22Q4 18 4 11V5ZM12 7V12M12 16V16.1',
  branch: 'M6 9A3 3 0 1 0 6 3A3 3 0 1 0 6 9M18 9A3 3 0 1 0 18 3A3 3 0 1 0 18 9M6 21A3 3 0 1 0 6 15A3 3 0 1 0 6 21M6 9V15M18 9Q18 17 9 17',
  search: 'M18 10.5A7.5 7.5 0 1 1 3 10.5A7.5 7.5 0 1 1 18 10.5M16 16L21 21',
  close: 'M6 6L18 18M18 6L6 18',
  copy: 'M9 8H19Q21 8 21 10V19Q21 21 19 21H10Q8 21 8 19V10Q8 8 9 8ZM4 16Q3 16 3 14V5Q3 3 5 3H14Q16 3 16 5',
  help: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12M9 9C9 5 15 5 15 9C15 12 12 11 12 14M12 17V17.1',
  timer: 'M12 6A8 8 0 1 1 12 22A8 8 0 1 1 12 6M12 14L15 11M10 2H14M12 2V6M18 8L20 6',
  sort: 'M3 8L7 4L11 8M7 4V20M13 16L17 20L21 16M17 20V4',
  chart: 'M4 20V12M12 20V4M20 20V9'
}

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'icon')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}

export function el(tag, cls, ...items) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  n.append(...items.filter(i => i != null))
  return n
}
export const div = (cls, ...items) => el('div', cls, ...items)
export const span = (cls, ...items) => el('span', cls, ...items)
export const small = text => el('small', '', text)
export const field = (key, value) => div('row field', span('', key), el('b', '', value))
export const glyph = (name, tone) => span('glyph ' + tone, icon(name))
export const badge = (text, cls) => span('badge ' + cls, text)
export function status(t) {
  const action = actions[actionOf(t)]
  return action ? badge(action[0], action[2]) : badge(states[t.state], t.state)
}
export function button(cls, label, fn, ...items) {
  const b = el('button', cls, ...items)
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  b.onclick = fn
  return b
}
export function link(href, cls, ...items) {
  const a = el('a', cls, ...items)
  a.href = href
  return a
}
export function scoped(path, params = {}) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries({ project, ...params })) if (value) search.set(key, value)
  return path + (search.size ? '?' + search : '')
}
export function select(id, label, choices, symbol) {
  const control = el('select')
  control.id = id
  control.setAttribute('aria-label', label)
  for (const [text, value] of choices) control.add(new Option(text, value))
  return el('label', 'select', symbol ? icon(symbol) : null, control, icon('down'))
}
export const empty = (symbol, title, ...items) =>
  div('empty', glyph(symbol, 'neutral'), el('h3', '', title), ...items)

export function projectName(data, id) {
  const item = data.projects?.find(p => p.id === id)
  if (!item) return data.projectName
  return data.projects.some(p => p.id !== id && p.name === item.name) ? item.name + ' · ' + id : item.name
}

export function pager(total, page, size, move) {
  const pages = Math.max(1, Math.ceil(total / size))
  const prev = button('icon-btn', '上一页', () => move(page - 1), icon('left'))
  const next = button('icon-btn', '下一页', () => move(page + 1), icon('right'))
  prev.disabled = page <= 1
  next.disabled = page >= pages
  return div('row pager', small('共 ' + total + ' 条'), div('inline', prev, span('', page + ' / ' + pages), next))
}

export function closeOnBackdrop(dialog) {
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return
    const r = dialog.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close()
  })
}

export async function read(url, signal = AbortSignal.timeout(10000)) {
  const res = await fetch(url, { cache: 'no-store', signal })
  if (!res.ok) throw Object.assign(Error('Request failed'), { status: res.status })
  return res.json()
}

function showScope(data) {
  if (data.projects) {
    const choices = [['全部项目', ''], ...data.projects.map(p => [projectName(data, p.id), p.id])]
    $('scope').replaceChildren(select('project', '选择项目', choices, 'folder'))
    const control = $('project')
    control.value = project
    control.onchange = () => {
      const url = new URL(location.href)
      if (control.value) url.searchParams.set('project', control.value)
      else url.searchParams.delete('project')
      url.searchParams.delete('page')
      location.assign(url)
    }
  } else {
    $('scope').replaceChildren(span('inline current-project', icon('folder'), span('truncate', data.projectName)))
  }
}

export function mount() {
  for (const item of document.querySelectorAll('[data-icon]')) item.replaceWith(icon(item.dataset.icon))
  for (const a of document.querySelectorAll('a[data-route]')) a.href = scoped(a.getAttribute('href'))
  for (const dialog of document.querySelectorAll('dialog')) closeOnBackdrop(dialog)
}

export function connect({ load, paint, afterRefresh, onDisconnect, seconds = 5 }) {
  const refresh = button('icon-btn', '立即刷新', () => update(), icon('sync'))
  const interval = select('interval', '自动刷新间隔', [
    ['5 秒', 5], ['15 秒', 15], ['60 秒', 60], ['手动', 0]
  ], 'clock')
  $('sync').append(span('stamp', '连接中'), refresh, interval)
  const control = $('interval')
  const key = 'factory.refresh.' + (location.pathname === '/monitor' ? 'monitor' : 'console')
  try { seconds = sessionStorage.getItem(key) ?? seconds } catch {}
  control.value = String(seconds)
  const stamp = $('sync').querySelector('.stamp')
  let timer, busy = false, previous, catalog
  function schedule() {
    clearTimeout(timer)
    if (Number(control.value) && !document.hidden) timer = setTimeout(update, control.value * 1000)
  }
  control.onchange = () => {
    try { sessionStorage.setItem(key, control.value) } catch {}
    schedule()
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Number(control.value)) update()
    else schedule()
  })
  async function update() {
    if (busy) return
    busy = true
    refresh.setAttribute('aria-busy', 'true')
    try {
      const data = await load()
      // Avoid rebuilding controls, selection or an open drawer on a clock tick.
      const { updatedAt, ...snapshot } = data
      const next = new Date(updatedAt).toDateString() +
        JSON.stringify(snapshot, (key, value) => key === 'from' || key === 'to' ? undefined : value)
      const list = JSON.stringify(data.projects ?? data.projectName)
      if (list !== catalog) { showScope(data); catalog = list }
      if (next !== previous) { paint(data); previous = next }
      stamp.textContent = '更新于 ' + time(updatedAt)
      stamp.title = new Date(updatedAt).toLocaleString('zh-CN')
      document.body.dataset.connection = 'online'
      if ($('connection')) $('connection').textContent = '本机已连接'
      $('warning').hidden = true
      $('loading').hidden = true
      afterRefresh?.()
    } catch (error) {
      document.body.dataset.connection = 'offline'
      if ($('connection')) $('connection').textContent = '连接中断'
      if (!previous) stamp.textContent = '连接中断'
      const message = error.status === 404 && project ? '找不到所选项目。' :
        previous ? '连接中断，当前显示上次读取的数据。' : '暂时无法读取数据，请检查本机服务。'
      $('warning').replaceChildren(icon('alert'), span('', message),
        project && error.status === 404 ? link(location.pathname, 'link', '返回默认视图') :
          button('link', '重新连接', update, '重试'))
      $('warning').hidden = false
      $('loading').hidden = true
      onDisconnect?.(update)
    } finally {
      busy = false
      refresh.removeAttribute('aria-busy')
      schedule()
    }
  }
  update()
  return update
}
