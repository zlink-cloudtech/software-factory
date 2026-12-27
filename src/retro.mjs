// 仅使用阶段计数、机器检查、历史评审判词与白名单数值指标。
// 错误详情、检查输出、评审正文、工单标题等原始内容一律不进入报告。
import { storage, readEvents } from './storage.mjs'
import { metrics } from './metrics.mjs'
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import path from 'node:path'
import { TICKET_STATES as STATES } from './contract.mjs'

const LABELS = { planned:'已建需求', candidate:'开发候选', 'needs-clarification':'待澄清', queued: '排队', running: '运行中', merged: '已合并', held: '拦截', failed: '失败', 'needs-human': '待人工确认', 'merge-queued': '等待合并', 'pr-ready': '待创建 PR', 'pr-open': '已创建 PR', rejected: '已拒绝' }
const PLANNING = ['spec', 'spec-drafted', 'clarify', 'clarification-required', 'needs-clarification', 'queued', 'clarified', 'tech', 'tech-planned', 'spec-check', 'spec-gate', 'spec-fix', 'spec-revised', 'issue', 'issue-ready']
const DELIVERY = ['build', 'check', 'repair', 'review', 'approve', 'policy', 'needs-human', 'merge-queued', 'rejected', 'integrate', 'pr-ready', 'pr-open']
const STAGES = [...PLANNING, ...DELIVERY]
const STAGE_OF = new Map(STAGES.map(s => [s, s]))
STAGE_OF.set('integration-check', 'integrate')
STAGE_OF.set('fast-forward', 'integrate')
// [类别, src/engine.mjs 与 src/invoke.mjs 的错误前缀, 改进动作]
const CATEGORIES = [
  ['受保护路径', /^Protected path:/, '在 spec/build 提示词中列出 protectedPaths，要求改动只落在非保护路径'],
  ['无改动', /^(?:No changes$|NO_CHANGES:)/, 'spec 写明目标文件与验收命令，build 和 repair 结束前核对工作树中本轮改动及相对基线的交付范围'],
  ['删除或类型变更', /^Deletion or type change:/, '提示词禁止删除文件、符号链接与模式变更；确需删除时拆成人工审批工单'],
  ['工作区或历史被改动', /^(?:Worker changed Git history|Unexpected edits or HEAD change|Expected clean checkout|Git operation in progress)/, '提示词禁止 git commit/reset/checkout；运行前确认主仓库工作区干净'],
  ['评审裁定无效', /^Missing or invalid review verdict/, '核对历史运行记录。当前工厂以机器检查决定是否返修'],
  ['审批驳回', /^Approval withheld:/, '核对历史运行的驳回依据和缺失证据'],
  ['修复预算耗尽', /^Repair budget exhausted:/, '拆小工单并在 spec 写明可执行的验收命令；调整 maxRepairs 需另立工单评估'],
  ['集成冲突', /^Integration conflict:/, '修改范围重叠的工单用 dependsOn 串行'],
  ['集成检查失败', /^Integration check failed/, '评审前在最新基线上复跑检查命令'],
  ['基线移动', /^Base moved during integration/, '集成期间暂停对基线分支的直接提交'],
  ['角色执行失败', /^(?:Empty \w+ result|未知 runner|岗位不存在|(?:spec|tech|build|repair|review|approve) (?:超时|已取消|执行失败|输出超过|未返回结果|缺少证据))/, '核对 runner 命令、agentTimeoutMs 与角色输出格式'],
  ['协调器中断', /^Coordinator interrupted/, '检查运行主机是否中途退出；确认未合并后再 retry']
]
const ACTIONS = { ...Object.fromEntries(CATEGORIES.map(([n, , a]) => [n, a])), 其他失败: '按失败阶段人工排查原始日志（不入报告），为高频原因补充固定分类', 未记录原因: '确认终态事件写入了 error 字段', 无效工单标识: '入队前按 src/engine.mjs 的 validId 规则校验 id' }

export function classify(message) {
  if (typeof message !== 'string' || !message.trim()) return null
  return CATEGORIES.find(([, re]) => re.test(message))?.[0] ?? '其他失败'
}

const sha = text => createHash('sha256').update(text, 'utf8').digest('hex')
const pct = (n, d) => d ? `${(n * 100 / d).toFixed(1)}%（${n}/${d}）` : '—'
const safeId = id => typeof id === 'string' && /^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i.test(id) ? id : null
// 只读真实普通文件：不跟随符号链接，超限视为缺失。
function readFile(file) {
  try { const st = fs.lstatSync(file); return st.isFile() && st.size <= 8 << 20 ? fs.readFileSync(file, 'utf8') : null } catch { return null }
}
function readJson(file) {
  try { const v = JSON.parse(readFile(file)); return v && typeof v === 'object' ? v : null } catch { return null }
}

// 累计单次运行；返回终态事件（merged/held/failed）或 null。
function readRun(dir, row, events) {
  const attempts = [dir,path.dirname(dir),path.dirname(path.dirname(dir))]
  const safe = attempts.every(d=>fs.lstatSync(d,{throwIfNoEntry:false})?.isDirectory())
  if (!safe && events === undefined) { row.missing++; return null }
  const raw = events ?? readFile(path.join(dir, 'events.jsonl'))
  if (raw == null) { row.missing++; return null }
  row.runs++
  let terminal = null, last = null
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    let e
    try { e = JSON.parse(line) } catch { row.damaged++; continue }
    if (!e || typeof e !== 'object' || typeof e.stage !== 'string') { row.damaged++; continue }
    const stage = STAGE_OF.get(e.stage)
    if (stage) {
      if (stage !== 'integrate' || last !== 'integrate') row.stages[stage]++ // 一次集成的三个事件只计一次
      last = stage
      if (safe && (e.stage === 'check' || e.stage === 'integration-check') && Number.isInteger(e.round) && e.round >= 0) {
        const ok = readJson(path.join(dir, `${e.round}-${e.stage}.json`))?.ok
        if (typeof ok !== 'boolean') continue
        if (e.stage === 'integration-check') { if (!ok) row.intFail++; continue }
        ok ? row.checkOk++ : row.checkFail++
        const verdict = ok ? readJson(path.join(dir, `${e.round}-review.json`))?.verdict : null
        if (ok && e.round > 0) row.fixed++
        if (verdict === 'PASS') row.reviewPass++
        else if (verdict === 'FAIL') row.reviewFail++
      }
    } else if (['merged', 'held', 'failed'].includes(e.stage)) terminal = { stage: e.stage, category: classify(e.error), at: last }
    else if (e.stage !== 'start') row.unknown++
  }
  return terminal
}

function summarize(store, ticket, seen) {
  const state = STATES.includes(ticket?.state) ? ticket.state : 'failed'
  const attempt = Number.isInteger(ticket?.attempt) && ticket.attempt > 0 ? ticket.attempt : 0
  const id = safeId(ticket?.id)
  const row = { id, state, attempt, runs: 0, missing: 0, damaged: 0, unknown: 0, checkOk: 0, checkFail: 0, reviewPass: 0, reviewFail: 0, fixed: 0, intFail: 0,
    stages: Object.fromEntries(STAGES.map(s => [s, 0])), failures: [], category: null, at: null, duplicate: Boolean(id && seen.has(id)) }
  if (row.duplicate) return row
  if (!id) { if (state === 'held' || state === 'failed') row.failures.push(row.category = '无效工单标识'); return row }
  seen.add(id)
  const base = path.join(store.dir, 'runs', id)
  let dirs = []
  const history = new Map()
  if (store.provider === 'sqlite') {
    for (const e of readEvents(store,id)) {
      if (e.attempt < 1) continue
      const key = String(e.attempt)
      if (!history.has(key)) history.set(key,[])
      history.get(key).push(JSON.stringify(e))
    }
    dirs = [...history.keys()]
  } else try {
    if (fs.lstatSync(path.dirname(base)).isDirectory() && fs.lstatSync(base).isDirectory()) dirs = fs.readdirSync(base, { withFileTypes: true })
      .filter(d => d.isDirectory() && /^[1-9]\d*$/.test(d.name)).map(d => d.name).sort((a, b) => a - b)
  } catch { /* 无运行记录 */ }
  let end = null
  for (const n of dirs) {
    end = readRun(path.join(base, n), row, history.get(n)?.join('\n'))
    if (end && end.stage !== 'merged') row.failures.push(end.category ?? '未记录原因')
  }
  if (state === 'held' || state === 'failed') {
    row.at = end?.at ?? null
    row.category = end && end.stage !== 'merged' ? row.failures.at(-1) : classify(ticket?.error) ?? '未记录原因'
    if (!end || end.stage === 'merged') row.failures.push(row.category) // 如协调器中断：只写工单、不写终态事件
  }
  return row
}

function usageTable({current,previous}) {
  const table = ['### 最近 48 小时与此前 48 小时', '']
  const stages = [...new Set([...Object.keys(current.stages),...Object.keys(previous.stages)])].sort()
  if (!stages.length) return [...table,'无阶段指标样本。旧运行不追填用量。','']
  table.push('用量按「总量（已上报样本数）」展示。— 表示未知。输入已含缓存命中。', '',
    '| 阶段 | 样本 | 失败 | 前期样本 | 前期失败 | P95 ms | 输入 token | 输出 token | 缓存命中 | 步骤 |',
    '|'+' --- |'.repeat(10))
  for (const name of stages) {
    const now = current.stages[name], before = previous.stages[name]
    const value = k => now?.usage[k].coverage ? now.usage[k].total+'（'+now.usage[k].coverage+'）' : '—'
    const cells = [name,now?.samples,now?.failures,before?.samples,before?.failures,now?.p95Ms,
      ...['inputTokens','outputTokens','cachedInputTokens','steps'].map(value)]
    table.push('| '+cells.map(v => v ?? '—').join(' | ')+' |')
  }
  return [...table,'']
}

function render(rows, hash, windows) {
  const sum = key => rows.reduce((a, r) => a + r[key], 0)
  const t = Object.fromEntries(['runs', 'missing', 'damaged', 'unknown', 'checkOk', 'checkFail', 'reviewPass', 'reviewFail', 'fixed', 'intFail'].map(k => [k, sum(k)]))
  const byState = Object.fromEntries(STATES.map(s => [s, rows.filter(r => !r.duplicate && r.state === s).length]))
  const sum2 = s => rows.reduce((a, r) => a + r.stages[s], 0)
  const stageTable = stages => [
    `| ${stages.join(' | ')} |`, `| ${stages.map(() => '---').join(' | ')} |`, `| ${stages.map(sum2).join(' | ')} |`, ''
  ]
  const live = rows.filter(r => !r.duplicate), checks = t.checkOk + t.checkFail, reviews = t.reviewPass + t.reviewFail, repairs = sum2('repair')
  const cats = {}
  for (const r of rows) for (const c of r.failures) cats[c] = (cats[c] ?? 0) + 1
  const L = ['# 软件工厂复盘报告', '', `> 内容摘要：\`${hash}\`。仅含计数与固定类别，不含错误详情、检查输出、评审正文与工单标题。`, '',
    '## 1. 概览', '', '| 指标 | 数值 |', '| --- | --- |', `| 工单（重复 id 仅计首次） | ${live.length} |`, ...STATES.map(s => `| ${LABELS[s]} | ${byState[s]} |`),
    `| 合并率（已合并 / 有尝试） | ${pct(byState.merged, live.filter(r => r.attempt > 0).length)} |`,
    `| 运行 | ${t.runs} 次有日志；缺失 ${t.missing}，损坏行 ${t.damaged}，未知阶段 ${t.unknown} |`,
    `| 检查通过（check.json ok） | ${pct(t.checkOk, checks)} |`, `| 历史评审 PASS（review.json verdict） | ${pct(t.reviewPass, reviews)} |`,
    `| 修复轮检查通过（机器检查） | ${pct(t.fixed, repairs)} |`, `| 集成检查失败 | ${t.intFail} |`, '',
    '## 2. 阶段统计', '', '### 规格与 Issue', '',
    '按 events.jsonl 统计。queued 记录答复后重新入队。规格修订 spec-fix 与代码修复 repair 分开计数。', '',
    ...stageTable(PLANNING), '### 开发与交付', '', 'approve 只表示历史机器人审批。integrate、integration-check 和可选的 fast-forward 合计为一次集成。pr-ready 和 pr-open 均未计为已合并。已拒绝包含人工拒绝和 PR 关闭未合并。', '',
    ...stageTable(DELIVERY), ...usageTable(windows), '## 3. 工单明细', '']
  if (!rows.length) L.push('暂无工单。')
  else {
    L.push('| 工单 | 状态 | 尝试 | 检查失败 | 历史评审 FAIL | 修复轮 | 修复轮检查通过 | 集成检查失败 | 失败类别 | 失败阶段 |', `|${' --- |'.repeat(10)}`)
    for (const r of rows) L.push(`| ${r.id ? `\`${r.id}\`${r.duplicate ? '（重复，已忽略）' : ''}` : '（无效标识）'} | ${LABELS[r.state]} | ${r.attempt} | ${r.checkFail} | ${r.reviewFail} | ${r.stages.repair} | ${r.fixed} | ${r.intFail} | ${r.category ?? '—'} | ${r.at ?? '—'} |`)
  }
  L.push('', '## 4. 改进建议', '')
  const tips = Object.entries(cats).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([c, n]) => [`“${c}”导致 ${n} 次失败或拦截（终态事件 error 分类）`, ACTIONS[c], `下次复盘该类别次数 ≤ ${Math.floor(n / 2)}`])
  const goal = (name, n, d, step) => `${name} ≥ ${Math.min(100, Math.ceil(n * 100 / d) + step)}%`
  if (t.checkFail) tips.push([`检查未通过 ${t.checkFail} 次，通过率 ${pct(t.checkOk, checks)}`, 'repair 先本地复现同一检查命令再提交', goal('检查通过率', t.checkOk, checks, 10)])

  if (repairs > t.fixed) tips.push([`修复 ${repairs} 轮，仅 ${t.fixed} 轮机器检查通过`, '根据失败的机器检查修复并重新执行同一命令', goal('修复轮检查通过率', t.fixed, repairs, 20)])
  if (!tips.length) L.push('未发现需要处理的执行失败或机器检查异常，不提出新建议。')
  tips.forEach(([why, act, metric], i) => L.push(`${i + 1}. 依据：${why}。动作：${act}。验证：${metric}。`))
  L.push('', '## 5. 约束', '', '- 建议由后续独立工单实施，并由非实施方 review 复核后合入。',
    '- 复盘不修改提示词、引擎配置、受保护路径、并发或修复预算，也不做合并或审批决定。', '')
  return L.join('\n')
}

function writeReport(root, hash, content) {
  let dir = root
  for (const part of ['.agents', 'notes', 'factory']) {
    dir = path.join(dir, part)
    try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
    const st = fs.lstatSync(dir)
    if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(dir) !== dir) throw Error('拒绝写入非真实目录：' + path.relative(root, dir))
  }
  const file = path.join(dir, `retro-${hash.slice(0, 16)}.md`), tmp = path.join(dir, `.retro-${process.pid}-${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600, flush: true })
    try { fs.linkSync(tmp, file) } catch (e) { // 已存在则只校验内容，不覆盖
      if (e.code !== 'EEXIST') throw e
      if (readFile(file) !== content) throw Error('已有报告与内容摘要不一致，拒绝覆盖：' + path.relative(root, file))
    }
    return path.relative(root, file)
  } finally { fs.rmSync(tmp, { force: true }) }
}

export function retro(root, tickets, { write = false } = {}) {
  if (typeof root !== 'string' || !root) throw TypeError('root 必须是非空路径字符串')
  if (!Array.isArray(tickets)) throw TypeError('tickets 必须是数组')
  if (typeof write !== 'boolean') throw TypeError('write 必须是布尔值')
  const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root)
  const store = fs.existsSync(root) ? storage(realRoot) : {dir:path.join(realRoot,'.factory','state')}
  return retroProject(store,tickets,write ? realRoot : null)
}

export function retroProject(store,tickets,realRoot=null) {
  const seen = new Set()
  const body = render(tickets.map(t => summarize(store, t, seen)), '{{hash}}', metrics(store,tickets))
  const hash = sha(body)
  const report = body.replace('{{hash}}', hash)
  if (!realRoot) return report
  return `${report}\n> 已写入 \`${writeReport(realRoot, hash, report)}\`（按内容摘要命名，重复写入不覆盖）。审核后可由人工晋升到 \`docs/\`。\n`
}
