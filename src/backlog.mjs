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

function parseIssue({body,title,labels,number},key) {
  const values = new Map()
  function set(field,value) {
    check(!values.has(field),'需求字段或标签重复')
    values.set(field,value.trim())
  }
  let section, lines = []
  function flush() {
    if (section) set(section,lines.join('\n'))
    section = undefined
    lines = []
  }
  // A published Factory issue uses "## 目标 · feat" and code-quoted bullets.
  // Hand-written issues may instead use one field per line.
  for (const raw of body.replace(/<!--[\s\S]*?-->/g,'').split(/\r?\n/)) {
    const line = raw.trim()
    const heading = line.match(/^#{1,6}\s+(.+)$/)
    const typed = heading?.[1].match(/^(?:目标|goal)\s*·\s*(\S+)$/i)
    const pair = line.match(/^(?:[-*]\s+)?([^:：]{1,24})[:：]\s*(.*)$/)
    const name = pair && fields.get(pair[1].trim().toLowerCase())
    if (heading || name) {
      flush()
      if (typed) set('type',typed[1])
      section = typed ? 'goal' : heading ? fields.get(heading[1].toLowerCase()) : name
      if (name && pair[2]) { set(name,pair[2]); section = undefined }
    } else if (section && line) lines.push(line.replace(/^[-*]\s+/,'').replace(/^`(.*)`$/,'$1'))
  }
  flush()
  const caps = []
  for (const label of labels.filter(l => routing.test(l))) {
    if (/^p\d+$/i.test(label)) set('priority',label)
    else {
      const [,name,value] = label.match(/^([^:：]+)[:：](.*)$/)
      const field = fields.get(name.toLowerCase())
      if (field === 'capabilities') caps.push(value.trim())
      else set(field,value)
    }
  }
  for (const text of [title,values.get('goal'),values.get('scope'),values.get('acceptance')])
    check(text && /[\p{L}\p{N}]/u.test(text) && !/^(?:无|暂无|略|不适用|none|n\/?a|null|<.*>)$|\{\{/i.test(text) &&
      !openDecisions(text).length,'请补全标题、目标、范围和验收标准')
  const type = values.get('type')?.toLowerCase() ?? 'feat'
  check(['feat','bug','refactor','doc'].includes(type),'需求类型无效')
  const priority = values.get('priority') ?? 'P2'
  check(/^p[0-3]$/i.test(priority),'优先级必须为 P0–P3')
  const team = values.get('team')
  check(team === undefined || token.test(team),'团队无效')
  if (values.has('capabilities')) caps.push(...list(values.get('capabilities')))
  check((!values.has('capabilities') || values.get('capabilities')) && caps.every(c => token.test(c)) &&
    new Set(caps).size === caps.length,'团队能力无效或重复')
  const deps = values.get('dependencies') ?? 'none'
  const ids = list(deps)
  check(deps && (ids.length || /^(?:none|无)$/i.test(deps)) && new Set(ids).size === ids.length &&
    ids.every(id => /^#[1-9]\d*$/.test(id) && Number.isSafeInteger(+id.slice(1)) && +id.slice(1) !== number),
  'Issue 依赖须为不重复的同仓库编号，且不能依赖自身')
  return {type,priority:+priority[1],team,capabilities:caps,dependsOn:ids.map(id => key(+id.slice(1)))}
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
