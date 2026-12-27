import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { checkDocChanges } from './doc-check.mjs'
import { docPolicy } from './doc-policy.mjs'
import { localLinks } from './doc-references.mjs'

const notes = '.agents/notes'
const archive = notes + '/archived/'
const states = ['proposed','implemented','rejected','archived']
const rules = /^AGENTS(?:\.[^.]+)?\.md$/
const readme = /^README(?:\.[^.]+)?\.md$/
const limit = 1024 * 1024
export const noteCategories = Object.freeze(['feature','bug-fix','simplification','architecture','process','testing'])
export const noteFilename = /^(\d{4}-\d\d-\d\d)-([\p{L}\p{N}][\p{L}\p{N}_-]*)(?:\.([a-z]{2,3}(?:-[a-z0-9]{2,8})*))?\.md$/u

export function validNoteDate(date) {
  return typeof date === 'string' && /^(?!0000)\d{4}-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date
}

// Do not normalize whitespace, punctuation, line endings or the end of file.
export function archiveNoteText(text,date) {
  const header = /^[^\r\n]+\r?\n\r?\n(状态： *implemented|Status: implemented)(\r?\n)(?=\r?\n)/.exec(text)
  if (!header || !validNoteDate(date)) throw Error('归档需要已实施的笔记和有效日期')
  const line = header[1].startsWith('状态') ? '归档：' : 'Archived: '
  return header[0] + line + date + header[2] + text.slice(header[0].length)
}

const headingNames = new Map([
  ['问题','Problem'],['方案','Proposal'],['决策','Decision'],['备选方案','Alternatives'],
  ['Alternatives considered','Alternatives'],['验收条件与风险','Acceptance criteria and risks'],
  ['影响与验证','Impact and verification'],['验收条件','Acceptance criteria'],['风险','Risks']
])

// Fenced examples and HTML comments must not supply metadata or sections.
function proseLines(text) {
  let fence
  return text.replaceAll('\r\n','\n').split('\n').map(line => {
    if (fence) {
      if (fence.test(line)) fence = undefined
      return ''
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (!marker) return line
    fence = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}\\s*$')
    return ''
  }).join('\n').replace(/<!--[\s\S]*?(?:-->|$)/g,'').split('\n')
}

function format(text,state,date,fail) {
  const archived = state === 'archived'
  const lines = text.split(/\r?\n/)
  const prose = proseLines(text)
  const status = /^(?:状态： *|Status: )(.+)$/.exec(prose[2])?.[1]
  const valid = state === 'rejected'
    ? /^rejected(?: +[—-] +\S.*| *（[^）]+）| +\([^)]+\))$/.test(status) && /[\p{L}\p{N}]/u.test(status.slice(8))
    : status === (archived ? 'implemented' : state)
  if (!valid || lines[2] !== prose[2] || prose.filter(line => /^ {0,3}(?:状态[：:]|Status[:：])/i.test(line)).length !== 1)
    fail('第 3 行须为唯一状态行，和目录一致，否决须注明理由，归档保留 implemented')
  const dates = prose.filter(line => /^ {0,3}(?:归档[：:]|Archived[:：])/i.test(line))
  if (archived) {
    const stamp = /^(?:归档： *|Archived: )(\d{4}-\d\d-\d\d)$/.exec(lines[3])?.[1]
    if (dates.length !== 1 || !validNoteDate(stamp) || stamp < date || Date.parse(stamp) > Date.now())
      fail('状态行下须有唯一有效归档日期，且不早于提案日期、不晚于今天')
    return stamp
  }
  if (dates.length) fail('活动笔记不得包含归档日期')
  if (!/^# (?:笔记： *|(?:Agent )?Note: )\S/.test(prose[0]) || lines[1] !== '' || lines[3] !== '')
    fail('首行须为 # 笔记：标题 或 # Note: Title，第 2、4 行留空')

  const sections = new Map()
  let section
  for (const line of prose.slice(4)) {
    const title = /^ {0,3}##\s+(.+?)\s*$/.exec(line)?.[1]
    if (title) {
      section = headingNames.get(title) ?? title
      if (state === 'implemented' && /^(?:Proposal\b|Plan\b|Migration plan\b|Acceptance criteria\b|方案|计划|迁移计划|实施计划|验收条件)/i.test(section))
        fail('已实施笔记应删除计划与提案小节，并写明实际决策与验证')
      if (state !== 'implemented' && section === 'Decision') fail('提案和否决笔记使用方案小节，不得标作已实施决策')
      if (sections.has(section)) fail('请合并重复的小节')
      sections.set(section,false)
    } else if (section && line.trim() && !/^ {0,3}#{1,6}(?:\s|$)/.test(line)) sections.set(section,true)
  }
  if (sections.keys().next().value !== 'Problem') fail('首节须为问题（Problem）')
  const required = ['Problem',state === 'implemented' ? 'Decision' : 'Proposal','Alternatives']
  if (state === 'implemented') required.push('Impact and verification')
  if (state === 'proposed') {
    if (sections.has('Acceptance criteria') || sections.has('Risks')) required.push('Acceptance criteria','Risks')
    else required.push('Acceptance criteria and risks')
  }
  const order = [...sections.keys()].filter(key => required.includes(key))
  if (order.length === required.length && order.some((key,i) => key !== required[i])) fail('必填小节顺序与笔记模板不符')
  for (const key of required) if (!sections.get(key)) fail('缺少小节或正文 ' + key)
}

// Walk only the document roots. Never descend through a link, including a
// symlink substituted for .agents, an evidence folder or an archived group.
function collect(root,issues) {
  const decisions = new Map(), active = new Map()
  let locked = new Set()
  function visit(path) {
    const fail = message => issues.push({path,message})
    const file = join(root,path)
    const info = lstatSync(file,{throwIfNoEntry:false})
    if (!info) return
    if (info.isSymbolicLink()) return fail('目录和文件不能是符号链接')
    const name = posix.basename(path)
    const directory = info.isDirectory()
    let decision = false
    if (path === '.agents' || path === notes || path === 'docs') {
      if (!directory) return fail('须为目录')
    } else if (path.startsWith(notes + '/')) {
      const parts = path.slice(notes.length+1).split('/')
      const [state,category] = parts
      if (info.isFile() && name === '.gitkeep') return
      if (info.isFile() && parts.length === 1 && name === 'archive-lock.json') {
        // The archive verifier owns lock validation. For offline checks only
        // the recorded groups can be exempt from today's language policy.
        try { locked = new Set(Object.keys(JSON.parse(readFileSync(file,'utf8')).files)) }
        catch { /* An invalid lock grants no exemptions. */ }
        return
      }
      if (directory) {
        if (parts.length === 1 && ['acceptance','factory'].includes(state)) return
        if (parts.length === 1 && !states.includes(state)) return fail('未知笔记状态目录')
        if (parts.length === 2 && !noteCategories.includes(category)) return fail('未知笔记分类目录')
        if (parts.length > 2) return fail('分类下不能再建子目录')
      } else if (rules.test(name) || (parts.length === 1 && readme.test(name))) {
        if (state === 'archived') return
      } else {
        if (parts.length !== 3) return fail('笔记必须位于 状态/分类/日期-主题.md，禁止集中索引')
        decision = true
      }
    } else if (!directory && !/\.md$/i.test(name)) return
    if (directory) {
      const children = path === '.agents' ? ['notes'] : readdirSync(file).sort()
      for (const child of children) visit(path + '/' + child)
      return
    }
    if (!info.isFile() || info.size > limit) return fail('须为不超过 1 MiB 的普通文本文件')
    const data = readFileSync(file)
    if (!isUtf8(data) || data.includes(0)) return fail('须为 UTF-8 文本')
    const text = data.toString()
    if (decision) decisions.set(path,text)
    if (!path.startsWith(archive)) active.set(path,text)
  }
  visit('.agents')
  visit('docs')
  for (const name of readdirSync(root).sort()) if (readme.test(name) || rules.test(name)) visit(name)
  return {decisions,active,locked}
}

function links(root,active,issues,retiring = []) {
  // Match common case-insensitive checkouts and decomposed Unicode names.
  const key = path => path.normalize('NFC').toLowerCase()
  const leaving = new Set(Array.from(retiring,key))
  for (const [path,text] of active) {
    if (leaving.has(key(path))) continue
    for (const link of localLinks(path,text,issues)) {
      const target = link.path
      const fail = message => issues.push({path,message:'第 ' + link.line + ' 行' + message})
      if (leaving.has(key(target)) || (key(target).startsWith(archive) && !rules.test(posix.basename(target)))) {
        fail('不能引用已归档或即将归档的笔记')
        continue
      }
      let file = root
      for (const part of link.route.split('/')) {
        file = join(file,part)
        let info
        try { info = lstatSync(file,{throwIfNoEntry:false}) }
        catch {
          fail('无法核对链接路径')
          break
        }
        if (!info) {
          if (target.startsWith(notes + '/') && noteFilename.test(posix.basename(target))) fail('引用的笔记不存在，请修复入链')
          break
        }
        if (info.isSymbolicLink()) {
          fail('链接路径不能经过符号链接')
          break
        }
        if (!info.isDirectory()) break
      }
    }
  }
}

export function checkNoteLinks(root,retiring = []) {
  const issues = []
  const {active} = collect(root,issues)
  links(root,active,issues,retiring)
  return issues
}

export function checkNoteFormat(text,state,date) {
  const errors = []
  format(text,state,date,message => errors.push(message))
  return errors
}

function identify(path) {
  const [state,category,name,extra] = path.slice(notes.length+1).split('/')
  if (extra !== undefined) return
  const match = noteFilename.exec(name)
  if (!match || !states.includes(state) || !noteCategories.includes(category)) return
  const [,date,topic,language] = match
  const stem = category + '/' + date + '-' + topic
  return {state,date,topic,language,stem,source:notes + '/' + state + '/' + stem + '.md'}
}

// Read immutable Git objects only. Use a single batch for large note trees and
// keep the original bytes (including CRLF and trailing newlines) for comparison.
export function readNoteBaseline(root,base) {
  if (typeof base !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw Error('invalid base')
  const git = (argv,input) => execFileSync('git',argv,{cwd:root,input,stdio:['pipe','pipe','pipe'],maxBuffer:64*limit})
  const tree = git(['ls-tree','-rlz',base + '^{commit}','--',notes]).toString()
  const previous = new Map(), ids = []
  for (const entry of tree.split('\0')) {
    const tab = entry.indexOf('\t')
    const header = entry.slice(0,tab), path = entry.slice(tab+1)
    if (!path || !identify(path)) continue
    const [mode,type,id,size] = header.split(/ +/)
    if (!/^100(?:644|755)$/.test(mode) || type !== 'blob' || Number(size) > limit) throw Error('invalid object')
    previous.set(path,undefined)
    ids.push(id)
  }
  if (!ids.length) return previous
  const batch = git(['cat-file','--batch'],ids.join('\n') + '\n')
  let offset = 0
  for (const path of previous.keys()) {
    const end = batch.indexOf(10,offset)
    const size = Number(batch.toString('ascii',offset,end).split(' ')[2])
    if (end < 0 || !Number.isSafeInteger(size)) throw Error('invalid batch')
    const data = batch.subarray(end+1,end+1+size)
    if (!isUtf8(data) || data.includes(0)) throw Error('invalid text')
    previous.set(path,data.toString())
    offset = end+size+2
  }
  return previous
}

function history(previous,decisions,issues) {
  const byTopic = new Map()
  for (const [path,text] of previous) {
    const note = identify(path)
    if (!note.language) byTopic.set(note.topic,note)
    if (note.state === 'implemented' && decisions.has(archive + note.stem + '.md')) {
      const target = path.replace(notes + '/implemented/',archive)
      if (!decisions.has(target)) issues.push({path:target,message:'首次归档须保留基线中的完整语言组'})
    }
    if (note.state === 'rejected' && decisions.has(path) && decisions.get(path) !== text)
      issues.push({path,message:'不得改写已否决的决定，前提变化时另提方案'})
    if (note.state === 'archived' && decisions.get(path) !== text)
      issues.push({path,message:'已封存的归档不得修改、移动或删除'})
  }
  for (const [path,text] of decisions) {
    const note = identify(path)
    if (!note) continue
    const old = byTopic.get(note.topic)
    const fail = message => issues.push({path,message})
    if (note.state === 'archived') {
      if (previous.has(path)) continue
      if (old?.state === 'archived') {
        fail('已封存的归档不得补译')
        continue
      }
      const source = path.replace(archive,notes + '/implemented/')
      const original = previous.get(source)
      if (!original || checkNoteFormat(original,'implemented',note.date).length) {
        fail('首次归档须有同名同分类且合规的基线 implemented 原文和译本')
        continue
      }
      const stamp = text.split(/\r?\n/,4)[3]?.slice(-10)
      if (!validNoteDate(stamp) || text !== archiveNoteText(original,stamp))
        fail('归档只能在基线已实施原文的状态行下增加归档日期')
    } else if (old?.state === 'rejected' && old.stem !== note.stem) {
      fail('不得移动已否决的决定')
    } else if (old && old.date !== note.date) {
      fail('必须保留原名中的首次提案日期')
    } else if (old && old.state !== note.state && (old.state !== 'proposed' || old.stem !== note.stem)) {
      fail('活动笔记只能由 proposed 原名原分类移到 implemented 或 rejected')
    }
  }
}

function inspect(root,policy,base,issues) {
  const {decisions,active,locked} = collect(root,issues)
  let previous
  if (base !== undefined) {
    try { previous = readNoteBaseline(root,base) }
    catch { issues.push({path:notes,message:'无法读取可信 Git 笔记基线'}) }
  }
  const byTopic = new Map(), groups = new Map(), working = new Map(), pending = new Set()
  for (const [path,text] of decisions) {
    const fail = message => issues.push({path,message})
    const note = identify(path)
    if (!note || !validNoteDate(note.date) || Date.parse(note.date) > Date.now()) {
      fail('文件名须为 yyyy-mm-dd-主题[.语言].md，日期有效且不晚于今天')
      continue
    }
    const {state,topic,source,language,date} = note
    if (byTopic.has(topic) && byTopic.get(topic) !== source) fail('同一主题不得有多个状态、分类或提案日期')
    byTopic.set(topic,source)
    const stamp = format(text,state,date,fail)
    if (state !== 'archived') {
      if (language && !policy.languages.includes(language)) {
        // Existing en/zh translations may remain after a policy change.
        // Editing or introducing a disabled translation still fails.
        if (!['en','zh'].includes(language) || (previous && previous.get(path) !== text))
          fail('未启用该译本语言 ' + language)
      } else working.set(path,text)
      continue
    }
    if (groups.has(source) && stamp !== groups.get(source)) fail('同组归档日期须一致')
    groups.set(source,stamp)
    // Historical groups retain the language set they had when sealed. The
    // archive lock checks the exact list and hashes even outside Git.
    if (previous ? previous.has(source) : locked.has(source)) continue
    const original = path.replace(archive,notes + '/implemented/')
    if (language && !policy.languages.includes(language)) {
      fail('归档包含未启用的译本语言 ' + language)
      continue
    }
    // Validate newly archived groups against the same pairing rules as
    // their implemented counterparts. Report issues at the destination.
    pending.add(note.stem)
    working.set(original,previous?.get(original) ?? text)
  }
  for (const source of groups.keys()) if (!decisions.has(source))
    issues.push({path:source,message:'归档组缺少主文'})
  const read = path => working.get(path)
  const report = checkDocChanges(root,policy,[...working.keys()],{read,readPrevious:previous ? path => previous.get(path) : read})
  for (const {path,message} of report.issues) {
    const target = pending.has(identify(path)?.stem) ? path.replace(notes + '/implemented/',archive) : path
    issues.push({path:target,message})
  }
  if (previous) history(previous,decisions,issues)
  links(root,active,issues)
  return decisions.size
}

export function checkNotes(root,policy = docPolicy(),{base} = {}) {
  const issues = []
  const files = inspect(root,policy,base,issues)
  return {ok:issues.length === 0,files,issues}
}
