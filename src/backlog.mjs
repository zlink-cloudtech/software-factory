import {createHash} from 'node:crypto'
import {backlogClient} from './adapters/backlog.mjs'
import {openDecisions} from './spec-schema.mjs'

const readyLabel = /^factory:ready$/i
const statusLabel = /^factory:(in-progress|in-review|blocked|merged|failed)$/i
const fields = new Map([
  ['goal','goal'],['目标','goal'],['scope','scope'],['范围','scope'],
  ['acceptance','acceptance'],['acceptance criteria','acceptance'],['验收标准','acceptance'],['验收','acceptance'],
  ['type','type'],['类型','type'],['需求类型','type'],['priority','priority'],['优先级','priority'],
  ['depends on','dependencies'],['dependson','dependencies'],['dependencies','dependencies'],['依赖','dependencies'],
  ['team','team'],['团队','team'],['capabilities','capabilities'],['capability','capabilities'],['能力','capabilities']
])
const token = /^[\p{L}\p{N}][\p{L}\p{N}._+-]{0,63}$/u
const routing = /^(?:p\d+|(?:type|team|capabilit(?:y|ies)|priority|depends on|依赖|类型|团队|能力|优先级)[:：].*)$/i
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const list = value => /^(?:none|无)$/i.test(value) ? [] : value.split(/[,，、\s]+/).filter(Boolean)
const check = (ok,message) => { if (!ok) throw Error(message) }
const knownTypes = ['feat','bug','refactor','doc','research']
const researchTypes = ['research','研究']

// Section titles written by the publication renderer.
const sections = new Map(Object.entries({
  '目标': 'goal', 'goal': 'goal',
  '范围': 'scope', 'scope': 'scope',
  '非目标': 'nonGoals', 'non-goals': 'nonGoals', 'non goals': 'nonGoals',
  '任务拆解': 'legacyTasks', 'tasks': 'legacyTasks',
  '验收标准': 'acceptance', 'acceptance': 'acceptance', 'acceptance criteria': 'acceptance',
  '用户故事': 'stories', 'user stories': 'stories',
  '场景': 'scenarios', 'scenarios': 'scenarios',
  '功能': 'features', 'features': 'features',
  '整体旅程验收': 'journey', '跨场景规则': 'rules', '非功能约束': 'constraints',
  '界面与体验': 'ui',
  '研究问题': 'question', '假设': 'hypothesis', '投入预算': 'budget', '停止条件': 'stop',
  '复现条件': 'reproduce', '实际表现': 'actual', '预期表现': 'expected',
  '不变量': 'invariants', '回归范围': 'regression', '回归验收': 'regressionAcceptance',
  '读者': 'audience', '信息需求': 'information'
}))

function isGoalTitle(value) {
  return /^(?:目标|goal)$/i.test(value)
}
function sectionKey(title) {
  const name = title.trim()
  if (name === '目标 · research') return 'goal'
  return sections.get(name) ?? sections.get(name.toLowerCase()) ?? sections.get(name.replace(/\s*·\s*\S+$/u, '').trim())
}

// A published Factory issue uses "## 目标 · feat" and Markdown subsections.
// Hand-written issues may instead use one field per line.
function parseSections(body) {
  const parsed = {values: new Map(), lists: new Map()}
  let current, sub, lines = []
  const flush = () => {
    if (current && lines.length) {
      const existing = parsed.lists.get(current) ?? []
      parsed.lists.set(current, [...existing, ...lines.slice()])
    }
    lines = []
  }
  for (const raw of body.replace(/<!--[\s\S]*?-->/g,'').split(/\r?\n/)) {
    const line = raw.trim()
    const heading = line.match(/^(#{1,6})\s+(.+)$/)
    const pair = line.match(/^(?:[-*]\s+)?([^:：]{1,24})[:：]\s*(.*)$/)
    const name = pair && fields.get(pair[1].trim().toLowerCase())
    if (heading && heading[1].length >= 2 && heading[1].length <= 6) {
      flush()
      if (heading[1].length >= 3) { if (current) lines.push({text: heading[2], sub, heading: true}); sub = heading[2]; continue }
      const key = sectionKey(heading[2])
      if (key === 'goal') {
        const typed = heading[2].match(/^(?:目标|goal)\s*·\s*(\S+)$/i)
        if (typed) parsed.values.set('type', typed[1])
      }
      current = key
      sub = undefined
    } else if (name && (line.startsWith(pair[1]) || /^(?:goal|scope|acceptance|type|priority|team|capabilities|dependencies|目标|范围|验收|类型|优先级|团队|能力|依赖|需求类型|验收标准|acceptance criteria|depends on)\s*[:：]/i.test(line))) {
      flush()
      if (parsed.values.has(name) || parsed.lists.has(name)) throw Error('需求字段或标签重复')
      parsed.values.set(name, pair[2].trim())
      current = undefined
    } else if (current && line) {
      lines.push({text: line.replace(/^[-*]\s+/,'').replace(/^`(.*)`$/,'$1'), sub})
    }
  }
  flush()
  return parsed
}

// A published body is machine-generated. Rebuild a comparable structure from
// it: plain lines, plus feature identifiers and acceptance entries per scenario.
function parsePublication(body) {
  const parsed = parseSections(body)
  const features = (parsed.lists.get('features') ?? []).map(({text}) => text.replace(/^`([^`]+)`.*$/, '$1'))
  const scenarios = []
  for (const row of parsed.lists.get('scenarios') ?? []) {
    const {text, sub, heading} = row
    if (heading) { scenarios.push({title: text, lines: [], features: [], acceptance: []}); continue }
    const target = scenarios.at(-1)
    if (!target) { scenarios.push({title: '', lines: [text], features: [], acceptance: []}); continue }
    if (text.startsWith('功能：')) {
      target.features = [...text.matchAll(/`([^`]+)`/g)].map(m => m[1])
    } else if (/^`AC\d+` · /.test(text)) target.acceptance.push(text)
    else target.lines.push(text)
  }
  return {parsed, features, scenarios,
    legacyTasks: (parsed.lists.get('legacyTasks') ?? []).map(({text}) => text)}
}

// A section's text may come from a field line (hand-written) or from the
// rendered list (published). Return all text found for that field.
function fieldText(values, lists, name) {
  const rows = []
  if (values.has(name)) rows.push(values.get(name))
  for (const row of lists.get(name) ?? []) {
    if (name === 'goal' && /^规格版本[:：]/.test(row.text)) continue
    rows.push(row.text)
  }
  // A published feat keeps acceptance inside its scenarios and journey.
  if (name === 'acceptance') {
    for (const row of lists.get('scenarios') ?? []) if (/^`AC\d+` · /.test(row.text)) rows.push(row.text)
    for (const row of lists.get('journey') ?? []) rows.push(row.text)
  }
  return rows
}

function missingField(values, lists) {
  const nameOf = { goal: '目标', scope: '范围', acceptance: '验收' }
  const valid = text => typeof text === 'string' && /[\p{L}\p{N}]/u.test(text) &&
    !/^(?:无|暂无|略|不适用|none|n\/?a|null|<.*>)$|\{\{/i.test(text.trim()) && !openDecisions(text).length
  const missing = []
  for (const field of ['goal', 'scope', 'acceptance']) {
    const rows = fieldText(values, lists, field)
    if (field === 'acceptance') {
      if (!rows.some(valid)) missing.push(nameOf[field])
    } else if (!rows.some(valid)) missing.push(nameOf[field])
  }
  return missing
}

function parseIssue({body,title,labels,number},key) {
  const {values, lists} = parseSections(body)
  const spec = parseIssueBody({body, title, labels, number})
  const type = values.get('type')?.toLowerCase() ?? spec.type ?? 'feat'
  check(knownTypes.includes(type),'需求类型无效')
  // Routing labels may override the body and fill fields the body omits.
  const routed = new Map()
  const caps = []
  for (const label of labels.filter(l => routing.test(l))) {
    if (/^p\d+$/i.test(label)) { routed.set('priority', label); continue }
    const [,name,value] = label.match(/^([^:：]+)[:：](.*)$/)
    const field = fields.get(name.toLowerCase())
    if (field === 'capabilities') caps.push(value.trim())
    else if (field) routed.set(field, value.trim())
  }
  const priority = routed.get('priority') ?? values.get('priority') ?? 'P2'
  check(/^p[0-3]$/i.test(priority),'优先级必须为 P0–P3')
  const team = routed.get('team') ?? values.get('team')
  check(team === undefined || token.test(team),'团队无效')
  if (values.has('capabilities')) caps.push(...list(values.get('capabilities')))
  check((!values.has('capabilities') || values.get('capabilities')) && caps.every(c => token.test(c)) &&
    new Set(caps).size === caps.length,'团队能力无效或重复')
  const deps = routed.get('dependencies') ?? values.get('dependencies') ?? 'none'
  const ids = list(deps)
  check(deps && (ids.length || /^(?:none|无)$/i.test(deps)) && new Set(ids).size === ids.length &&
    ids.every(id => /^#[1-9]\d*$/.test(id) && Number.isSafeInteger(+id.slice(1)) && +id.slice(1) !== number),
  'Issue 依赖须为不重复的同仓库编号，且不能依赖自身')
  // A title is required for every ticket; the body requirements are listed one
  // by one so the reporter knows exactly what to complete.
  check(typeof title === 'string' && title.trim() && /[\p{L}\p{N}]/u.test(title) && !openDecisions(title).length, '请补全标题')
  const missing = missingField(values, lists)
  check(!missing.length, '请补全：' + missing.join('、'))
  // Research tickets carry their own issue type and never become development
  // work: even a ready research Issue is refused before any Technical Plan.
  const research = researchTypes.includes(type)
  if (research) {
    const internals = ['question', 'hypothesis', 'budget', 'stop'].filter(name => !fieldText(values, lists, name).join(' ').trim())
    check(!internals.length, '研究 Issue 缺少：' + internals.join('、'))
  }
  return {
    type: research ? 'research' : type, priority: +priority[1], team, capabilities: caps, dependsOn: ids.map(id => key(+id.slice(1))),
    research, ...(research ? {researchLocked:true, reason:'research Issue 不进入开发：需人工复核证据、记录结论后关闭'} : {}),
    features: spec.features, scenarios: spec.scenarios, legacyTasks: spec.legacyTasks, acceptanceIds: spec.acceptance
  }
}

function source(root,config,options) {
  const {provider,repository,operators,readiness} = config?.pipelines ?? {}
  check(!('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env),'工厂工作进程无权访问需求池')
  check(['gh','glab'].includes(provider) && typeof repository === 'string' &&
    /^[\w.][\w.-]*(?:\/[\w.][\w.-]*)+$/.test(repository) &&
    !repository.split('/').some(part => part === '.' || part === '..') &&
    (provider === 'glab' || repository.split('/').length === 2),'需求池平台或仓库无效')
  check(readiness === 'manual' && Array.isArray(operators) && operators.length &&
    operators.every(name => typeof name === 'string' && /^[\w.-]+$/.test(name)),'需求池需要配置人工 Ready 操作员')
  const allowed = new Set(operators.map(name => name.toLowerCase()))
  const key = number => provider+':'+repository.toLowerCase()+'#'+number
  const api = backlogClient(root,{provider,repository},options)
  async function inspect(row) {
    const {title,body,number,labels,closed,url} = row
    const revision = hash([title,body,labels.filter(l => routing.test(l)).sort()])
    const item = {key:key(number),provider,number,url,revision,generation:'',title,body,closed,
      priority:2,type:'feat',ready:false,dependsOn:[],capabilities:[]}
    const reject = reason => ({...item,reason})
    if (closed) return reject('Issue 已关闭')
    if (labels.some(l => /^(?:duplicate|重复)$/i.test(l))) return reject('重复 Issue')
    const ready = labels.filter(l => readyLabel.test(l))
    if (ready.length !== 1) return reject('需要唯一的人工 Ready 标签')
    try { Object.assign(item,parseIssue(row,key)) }
    catch (error) { return reject(error.message) }
    if (item.researchLocked) {
      return {...item, ready:false, reason:item.reason}
    }
    const events = await api.events(number)
    const grant = events.find(e => readyLabel.test(e.label))
    if (!grant?.add || grant.label !== ready[0] || typeof grant.login !== 'string' ||
        !allowed.has(grant.login.toLowerCase())) return reject('Ready 授权不明或已撤销')
    item.generation = String(grant.id)
    const snapshot = await api.edits(row)
    if (snapshot.duplicate) return reject('重复 Issue')
    if (snapshot.changed || snapshot.edited >= grant.at ||
        events.some(e => e.at >= grant.at && (e.changed || routing.test(e.label))))
      return reject('需求已变更，请重新标记 Ready')
    return {...item,ready:true}
  }
  async function read(number) {
    const row = await api.get(number)
    const ticket = publication(row)
    if (ticket && !row.closed && row.labels.some(l => readyLabel.test(l))) {
      const matches = (await api.list()).filter(r => publication(r) === ticket)
      if (matches.length !== 1 || matches[0].number !== number)
        return {row,item:{...await inspect(row),ready:false,reason:'工厂工单重复发布或已变更'}}
    }
    return {row,item:await inspect(row)}
  }
  return {api,inspect,key,read,allowed}
}

const publication = row => row.body.match(/^<!-- factory-ticket:([\w.-]+) /)?.[1]

// Read the Product Spec embedded in an Issue body. Published tickets carry the
// new structure; hand-written and pre-split tickets supply one field per line
// and may carry a legacy task list, which is reference material only.
export function parseIssueBody({body, title = '', labels = [], number = 0}) {
  const {values, lists} = parseSections(body)
  const type = (values.get('type') || 'feat').toLowerCase()
  const text = name => fieldText(values, lists, name).join('\n')
  const feat = type === 'feat' && (lists.get('scenarios')?.length || lists.get('features')?.length || lists.has('stories'))
  if (feat) {
    const scenarios = []
    for (const row of lists.get('scenarios') ?? []) {
      const {text: line, heading} = row
      if (heading) {
        const [id, title, priority] = line.split(' · ').map(part => part.trim())
        const level = (priority ?? '').match(/^P[1-9]\d?$/)
        scenarios.push({id: id ?? '', title: title ?? '', priority: level ? level[0] : '', features: [], acceptance: []})
        continue
      }
      const target = scenarios.at(-1)
      if (!target) continue
      if (line.startsWith('功能：')) target.features = [...line.matchAll(/`([^`]+)`/g)].map(m => m[1])
      else if (/^`AC\d+` · /.test(line)) {
        const match = line.match(/^`(AC\d+)` · (.*?) · 验证方式 (.*)$/)
        if (match) target.acceptance.push({id: match[1], expected: match[2], verify: match[3]})
      }
    }
    const stories = (lists.get('stories') ?? []).map(({text: row}) => {
      const match = row.match(/^`(US\d+)` (.*)$/)
      return match ? match[1] + ' ' + match[2] : row
    })
    const features = (lists.get('features') ?? []).map(({text: row}) => {
      const match = row.match(/^`([^`]+)` (.*?)(?: · (.*))?$/)
      return match ? {id: match[1], title: match[2], description: match[3] ?? ''} : {id: '', title: row, description: ''}
    })
    const journey = (lists.get('journey') ?? []).map(({text: row}) => {
      const match = row.match(/^`(AC\d+)` · (.*?) · 验证方式 (.*)$/)
      return match ? {id: match[1], expected: match[2], verify: match[3]} : {id: '', expected: row, verify: ''}
    })
    const spec = {
      version: values.get('version') || '1.0',
      goal: text('goal'), scope: text('scope'), nonGoals: text('nonGoals'),
      stories, scenarios, features, journey
    }
    const acceptance = []
    for (const scenario of scenarios) acceptance.push(...scenario.acceptance)
    acceptance.push(...journey)
    const ids = acceptance.map(row => row.id)
    return {type, spec, acceptance: ids, features: features.map(row => row.id),
      baseline: {acceptance: ids, features: features.map(row => row.id)},
      legacyTasks: (lists.get('legacyTasks') ?? []).map(({text: row}) => row)}
  }
  const labelsMap = {reproduce: 'reproduce', actual: 'actual', expected: 'expected', invariants: 'invariants', regression: 'regression',
    audience: 'audience', information: 'information', question: 'question', hypothesis: 'hypothesis', budget: 'budget', stop: 'stop'}
  const spec = {version: values.get('version') || '1.0', goal: text('goal'), scope: text('scope'), nonGoals: text('nonGoals')}
  for (const name of Object.keys(labelsMap)) spec[name] = text(name)
  const acceptance = []
  for (const {text: row} of lists.get('acceptance') ?? []) {
    // Legacy published tickets wrap the whole row in one backtick pair.
    const match = row.match(/^`?(AC\d+)`? · (.*?) · 验证方式 (.*)$/)
    if (match) acceptance.push({id: match[1], expected: match[2], verify: match[3]})
  }
  // A hand-written Issue has one acceptance field and no identifiers. The
  // engine derives a single stable identifier so plans can bind to it.
  if (!acceptance.length) {
    const plain = text('acceptance').trim()
    if (plain) acceptance.push({id: 'AC1', expected: plain, verify: plain})
  }
  spec.acceptance = acceptance
  const ids = acceptance.map(row => row.id)
  return {type, spec, acceptance: ids, features: [], baseline: {acceptance: ids, features: []},
    legacyTasks: (lists.get('legacyTasks') ?? []).map(({text: row}) => row)}
}


export async function scanBacklog(root,config,options = {}) {
  const {api,inspect} = source(root,config,options)
  const items = [], seen = new Set(), publications = new Map()
  for (const row of await api.list()) {
    check(!seen.has(row.number),'远端返回重复 Issue 编号')
    seen.add(row.number)
    const item = await inspect(row)
    const ticket = publication(row)
    if (ticket) {
      if (publications.has(ticket)) {
        for (const duplicate of [item,publications.get(ticket)])
          Object.assign(duplicate,{ready:false,reason:'工厂工单重复发布'})
      }
      publications.set(ticket,item)
    }
    items.push(item)
  }
  return items
}

export async function readBacklogIssue(root,config,number,options = {}) {
  return (await source(root,config,options).read(number)).item
}

export async function syncBacklogStatus(root,config,item,status,options = {}) {
  const {api,read,key} = source(root,config,options)
  const label = 'factory:'+status
  check(status === 'released' || statusLabel.test(label),'需求池状态无效')
  check(item?.key === key(item?.number),'需求池仓库或编号不一致')
  const {row,item:current} = await read(item.number)
  const verify = latest => check(latest.ready && latest.revision === item.revision &&
    latest.generation === item.generation,'Issue 审批、状态或版本已变更，请重新扫描')
  if (status === 'merged' && current.closed && current.revision === item.revision) return current
  verify(current)
  const existing = row.labels.filter(l => statusLabel.test(l))
  const remove = existing.filter(l => l.toLowerCase() !== label)
  const add = status !== 'released' && remove.length === existing.length ? label : undefined
  await api.update(item.number,add,remove)
  if (status !== 'merged') return current
  // Recheck after label writes, including prior partial successes on retry.
  verify((await read(item.number)).item)
  const closed = await api.close(item.number)
  check(closed.title === current.title && closed.body === current.body,'关闭期间 Issue 内容发生变化，请人工核对')
  return {...current,closed:true,ready:false}
}

export async function addMergeLabel(root,config,pr,options = {}) {
  const {api,allowed} = source(root,config,options)
  check(Number.isSafeInteger(pr?.number) && pr.number > 0 && typeof pr.head === 'string' &&
    /^[a-f0-9]{40}$/.test(pr.head) && typeof pr.branch === 'string' && pr.branch.startsWith('factory/') &&
    typeof config.baseBranch === 'string' && config.baseBranch && config.baseBranch !== pr.branch,'工厂 PR/MR 参数无效')
  await api.mergeLabel(pr,config.baseBranch,allowed)
}
