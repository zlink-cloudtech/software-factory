import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const idPattern = /^(?:AC[1-9]\d*|scope)$/
const revisionPattern = /^[a-f0-9]{64}$/
const acceptanceHeading = /^(?:验收(?:条件|标准)?|回归验收|整体旅程验收|acceptance(?: criteria)?)$/i
const declaration = /^`?(AC[1-9]\d*)`?\s*[:：·.)、]\s*\S/

export function commandPassed(result) {
  return result?.ok === true && result.code === 0 && result.timedOut === false && result.signal == null
}

// Match criterion declarations, not references from task lists or prose.
export function issueCriteria(body) {
  const ids = []
  let section = false, unnumbered = false, fence
  for (const raw of body.replace(/<!--[\s\S]*?-->/g,'').split(/\r?\n/)) {
    const line = raw.trim()
    const marker = /^(?:`{3,}|~{3,})/.exec(line)?.[0]
    if (marker) {
      if (!fence) fence=marker
      else if (marker[0]===fence[0] && marker.length>=fence.length) fence=undefined
      continue
    }
    if (fence) continue
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    if (heading) {
      section=acceptanceHeading.test(heading[1])
      continue
    }
    const bullet = /^[-*+]\s+/.test(line)
    let text = line.replace(/^[-*+]\s+/,'')
    const field = /^([^:：]{1,24})[:：]\s*(.*)$/.exec(text)
    const inline = field && acceptanceHeading.test(field[1].trim())
    if (inline) {
      text=field[2]
      section=true
    }
    const id = declaration.exec(text)?.[1] ??
      ((section || inline) ? /^`?(AC[1-9]\d*)`?\s+\S/.exec(text)?.[1] : undefined)
    if (id) ids.push(id)
    else if ((inline || (section && bullet)) && text) unnumbered=true
  }
  if (ids.length>64 || new Set(ids).size!==ids.length) throw Error('验收编号重复或超出上限')
  return unnumbered || !ids.length ? [...ids,'scope'] : ids
}

// Only the project configuration can associate an executable with a
// criterion. In particular, neither model text nor the PR can choose argv.
export function acceptanceChecks(config,scope,revision,ids) {
  const table = config.acceptanceChecks
  if (table === undefined) return new Map()
  if (!table || typeof table!=='object' || Array.isArray(table)) throw Error('Invalid acceptanceChecks')
  if (!Object.hasOwn(table,scope)) return new Map()
  const entry = table[scope]
  const {criteria} = entry ?? {}
  if (!revisionPattern.test(entry?.revision) || !criteria || typeof criteria!=='object' || Array.isArray(criteria) ||
      !Object.keys(criteria).length || Object.entries(criteria).some(([id,argv])=>!idPattern.test(id) ||
        !Array.isArray(argv) || typeof argv[0]!=='string' || !argv[0].trim() ||
        argv.some(arg=>typeof arg!=='string' || arg.includes('\0'))))
    throw Error('Invalid acceptanceChecks entry')
  if (entry.revision!==revision || Object.keys(criteria).some(id=>!ids.includes(id)))
    throw Error('验收命令对应的规格版本或验收编号已变更，请更新项目策略')
  return new Map(Object.entries(criteria))
}

export function acceptanceIdentity(config,issue,ref) {
  const {key,title,body,revision,generation} = issue
  const {number,head,base,sourceBranch,fence} = ref
  const ids = issueCriteria(body)
  const commands = acceptanceChecks(config,key,revision,ids)
  const binding = digest([1,key,title,body,revision,generation,number,head,base,sourceBranch,fence,
    config.baseBranch,config.check,config.checkEnv,config.checkTimeoutMs,[...commands]])
  return {binding,ids,commands}
}

function receiptPath(store,identity,create=false) {
  const dir = join(store.dir,'acceptance')
  if (create) mkdirSync(dir,{recursive:true,mode:0o700})
  const stat = lstatSync(dir,{throwIfNoEntry:false})
  if (stat && !stat.isDirectory()) throw Error('Invalid acceptance directory')
  return join(dir,identity.binding+'.json')
}

export function readAcceptance(store,identity) {
  const file = receiptPath(store,identity)
  const stat = lstatSync(file,{throwIfNoEntry:false})
  if (!stat) return
  if (!stat.isFile() || stat.nlink!==1 || (stat.mode&0o077) || stat.size>256*1024)
    throw Error('Invalid acceptance receipt')
  const row = JSON.parse(readFileSync(file,'utf8'))
  if (row.binding!==identity.binding || !/^[a-f0-9]{40}$/.test(row.tree) ||
      !Array.isArray(row.criteria) || row.criteria.length!==identity.ids.length ||
      row.criteria.some((criterion,index)=>criterion?.id!==identity.ids[index] ||
        (identity.commands.has(criterion.id)
          ? criterion.source!=='command' || typeof criterion.result?.ok!=='boolean'
          : criterion.source!=='manual' || (criterion.confirmation!==null &&
            !(criterion.confirmation?.actor && criterion.confirmation?.at && criterion.confirmation?.reason)))))
    throw Error('Invalid acceptance receipt')
  return row
}

export function writeAcceptance(store,identity,row) {
  const file = receiptPath(store,identity,true)
  const tmp = file+'.'+randomUUID()
  try {
    writeFileSync(tmp,JSON.stringify({...row,binding:identity.binding}),{flag:'wx',mode:0o600,flush:true})
    renameSync(tmp,file)
  } finally { rmSync(tmp,{force:true}) }
}

export function acceptanceResult(row,ids) {
  if (!row) return {status:'needs-human',reason:'acceptance-missing',missing:ids}
  if (row.collecting===true) return {status:'waiting',reason:'acceptance-incomplete'}
  if (!commandPassed(row.integration))
    return {status:'blocked',reason:'acceptance-integration-failed'}
  const failed = row.criteria.filter(c=>c.source==='command' && !commandPassed(c.result)).map(c=>c.id)
  if (failed.length) return {status:'blocked',reason:'acceptance-failed',failed}
  const missing = row.criteria.filter(c=>c.source==='manual' && c.confirmation===null).map(c=>c.id)
  if (missing.length) return {status:'needs-human',reason:'acceptance-manual',missing}
  return {status:'verified'}
}
