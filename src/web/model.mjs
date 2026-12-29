// Display vocabulary and pure view models shared by the two browser clients.
export const states = {
  queued: '排队中', running: '执行中', planned: '已建需求', candidate: '开发候选',
  'needs-clarification': '待澄清', 'needs-human': '待人工确认', held: '已拦截', failed: '执行失败',
  'merge-queued': '等待合并', 'pr-ready': '待创建 PR', 'pr-open': '已创建 PR',
  merged: '已合入', rejected: '已拒绝'
}
export const stages = {
  ...states, start: '开始', spec: '起草规格', clarify: '需求澄清', 'clarification-required': '发现未决事项',
  'spec-drafted': '已起草', clarified: '已澄清', tech: '技术规划', 'tech-planned': '已拆解技术任务',
  'spec-check': '独立规格检查', 'spec-fix': '规格修复', 'spec-revised': '已修订', 'spec-gate': '规格检查',
  issue: '同步 Issue', 'issue-ready': 'Issue 已核对', build: '开发', check: '自动检查', review: '独立评审',
  repair: '缺陷修复', approve: '历史审批', policy: '规则检查', integrate: '集成',
  'integration-check': '集成复测', 'fast-forward': '更新基线'
}
export const kinds = { software: '软件', skill: '技能', mcp: 'MCP 服务', readme: '说明文档' }
export const kindName = key => Object.hasOwn(kinds, key) ? kinds[key] : kinds.software
export const modes = { auto: '自动', manual: '人工确认', 'risk-based': '按风险确认' }
export const roomStates = {
  requesting: '派单请求中', requested: '已请求', scheduled: '已排程', posted: '已进群', answered: '已回执'
}
export const actions = {
  'needs-human': ['待人工确认', 'userCheck', 'purple'],
  'needs-clarification': ['待澄清', 'message', 'amber'],
  held: ['已拦截', 'shield', 'orange'],
  failed: ['执行失败', 'alert', 'red'],
  'pr-ready': ['待创建 PR', 'branch', 'blue'],
  'pr-check': ['待核对 PR', 'branch', 'amber'],
  sync: ['待本地同步', 'sync', 'blue']
}
export function actionOf(t) {
  if (t.history) return
  if (t.state === 'pr-open') {
    if (t.autoMerge === 'merged') return 'sync'
    if (t.autoMerge === 'blocked' || t.autoMerge === 'unavailable') return 'pr-check'
  }
  if (Object.hasOwn(actions, t.state)) return t.state
}

export function historyLabel({ reason, by, pr }) {
  if (reason === 'superseded') return '已由 ' + by + ' 替代'
  if (reason === 'verify') return 'PR #' + pr + ' · 待补验收'
  if (reason === 'delivered') return '已由 PR #' + pr + ' 交付'
  return '已结束'
}

export function matching(tickets, { history = false, state, search = '', kind, sort } = {}) {
  const query = search.trim().toLowerCase()
  return tickets.filter(t => {
    if (!!t.history !== history || (kind && t.kind !== kind)) return false
    if (state === 'attention' ? !actionOf(t) : state && state !== t.state && state !== actionOf(t)) return false
    const keys = [t.id, t.title]
    if (t.issueNumber) keys.push('#' + t.issueNumber)
    if (t.prNumber) keys.push('PR #' + t.prNumber)
    return keys.join(' ').toLowerCase().includes(query)
  }).sort((a, b) => {
    const delta = (b.updatedAt || '').localeCompare(a.updatedAt || '')
    return sort === 'oldest' ? -delta : delta
  })
}

export function overview(data) {
  const current = matching(data.tickets)
  const stats = data.currentStats ?? data.stats
  const attention = current.filter(actionOf)
  const waiting = stats.queued + stats['merge-queued']
  const active = stats.running
  const missing = data.knowledge.some(source => source.required && !source.available)
  let title, tone, text
  if (active) {
    title = '工厂运行中'
    tone = 'green'
    text = active + ' 张工单执行中' + (waiting ? '，' + waiting + ' 张等待执行' : '，暂无排队工单')
  } else if (attention.length || missing) {
    title = '等待处理'
    tone = 'amber'
    text = attention.length ? attention.length + ' 张工单需要处理' : '请检查必需的知识库入口'
  } else if (waiting) {
    title = '等待执行'
    tone = 'blue'
    text = waiting + ' 张工单正在排队'
  } else {
    title = '工厂待机中'
    tone = 'neutral'
    text = stats.total || data.historyStats ? '当前没有正在执行的工单' : '添加第一张工单，开始生产'
  }
  return { current, stats, attention, missing, title, tone, text }
}

export function stageSummary(window) {
  const rows = Object.values(window.stages)
  const sum = key => rows.reduce((n, row) => n + row[key], 0)
  const samples = sum('samples'), failures = sum('failures')
  return {
    samples, failures,
    durationMs: samples ? sum('durationMs') : null,
    success: samples ? (samples - failures) / samples : null
  }
}

export const number = value => value == null ? '—' : value.toLocaleString('zh-CN')
export const percent = value => value == null ? '—' : value.toLocaleString('zh-CN', {
  style: 'percent', maximumFractionDigits: 1
})
export function duration(ms) {
  if (ms == null) return '—'
  if (ms < 1000) return Math.round(ms) + ' 毫秒'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' 秒'
  if (ms < 3600000) return (ms / 60000).toFixed(1) + ' 分钟'
  return (ms / 3600000).toFixed(1) + ' 小时'
}
export const time = at => at ? new Date(at).toLocaleTimeString('zh-CN', { hour12: false }) : '—'
export function recentTime(at, now) {
  if (!at) return '—'
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? time(at).slice(0, 5) : timestamp(at).split(' ')[0]
}
export function timestamp(at) {
  if (!at) return '—'
  const date = new Date(at)
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }) + ' ' + time(at)
}
