import { isUtf8 } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync
} from 'node:fs'
import { join, posix } from 'node:path'
import { checkDocChanges } from './doc-check.mjs'
import { docPolicy } from './doc-policy.mjs'
import {
  archiveNoteText, checkNoteFormat, checkNoteLinks, noteCategories, noteFilename, readNoteBaseline, validNoteDate
} from './note-check.mjs'

const archive = '.agents/notes/archived'
const manifest = '.agents/notes/archive-lock.json'
const temp = manifest + '.tmp'
const implemented = '.agents/notes/implemented'
const stat = file => lstatSync(file,{throwIfNoEntry:false})
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// Check each ancestor before reading or creating anything below it. All paths
// passed here come from the closed note tree, never from a manifest key.
function inspect(root, path, directory = false) {
  let file = root, info
  const parts = path.split('/')
  for (const [i,name] of parts.entries()) {
    file = join(file,name)
    info = stat(file)
    if (!info) return
    const expectDirectory = directory || i < parts.length - 1
    if (expectDirectory ? !info.isDirectory() : !info.isFile()) {
      throw Error('拒绝符号链接或异常文件 ' + path)
    }
  }
  return info
}

function primaryPath(path) {
  const [kind,file,...rest] = path.slice(archive.length + 1).split('/')
  const name = noteFilename.exec(file)
  if (!path.startsWith(archive + '/') || !noteCategories.includes(kind) || rest.length ||
      !name || !validNoteDate(name[1])) return
  return archive + '/' + kind + '/' + name[1] + '-' + name[2] + '.md'
}

function parse(bytes) {
  let data
  try { data = JSON.parse(bytes) } catch { throw Error('归档清单不是有效 JSON') }
  if (!record(data) || data.version !== 1 || !record(data.files) || Object.keys(data).length !== 2 ||
      !Object.entries(data.files).every(([path,value]) => primaryPath(path) &&
        typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value))) {
    throw Error('归档清单格式或 sha256 无效')
  }
  return data.files
}

// Distinguish a missing lock at a valid commit from an unavailable baseline.
// The latter must fail closed even if the current tree is completely empty.
export function noteHead(root) {
  if (!stat(join(root,'.git'))) return
  const result = spawnSync('git',['rev-parse','--verify','--quiet','HEAD'],{cwd:root,encoding:'utf8'})
  if (result.status === 1) return
  if (result.status !== 0) throw Error('无法读取 Git 归档基线')
  return result.stdout.trim()
}

function baseline(root, base = noteHead(root)) {
  function git(...args) {
    const result = spawnSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:16 * 1024 * 1024})
    if (result.status !== 0) throw Error('无法读取 Git 归档基线')
    return result.stdout
  }
  if (base === undefined) return
  if (typeof base !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) {
    throw Error('归档基线须为完整的 Git 提交 SHA')
  }
  const entry = git('ls-tree',base + '^{commit}','--',manifest)
  if (!entry) return {base}
  const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry)?.[1]
  if (!blob) throw Error('Git 基线归档清单不是普通文件')
  return {base,previous:parse(git('cat-file','blob',blob))}
}

function verify(root, base) {
  const issues = [], found = new Set()
  const problem = (path,message) => issues.push({path,message})
  let bytes, seals = {}
  try {
    if (inspect(root,manifest)) {
      bytes = readFileSync(join(root,manifest))
      seals = parse(bytes)
    }
    const history = baseline(root,base)
    base = history?.base
    const previous = history?.previous
    if (previous && !bytes) problem(manifest,'不得删除已提交的归档清单')
    for (const path of Object.keys(seals)) {
      const primary = primaryPath(path)
      if (!Object.hasOwn(seals,primary)) problem(path,'归档清单缺少同组主文')
      if (previous?.[primary] && !previous[path]) problem(path,'已封存的归档不得补译')
    }
    for (const [path,digest] of Object.entries(previous ?? {})) {
      if (seals[path] !== digest) problem(path,'不得改写或删除基线中的归档记录')
    }
  } catch (error) { problem(manifest,error.message) }

  function visit(dir) {
    for (const entry of readdirSync(join(root,dir),{withFileTypes:true})) {
      const path = dir + '/' + entry.name
      if (dir === archive && entry.isDirectory() && noteCategories.includes(entry.name)) {
        visit(path)
        continue
      }
      if (!entry.isFile()) {
        problem(path,'归档仅接受普通文件和指定分类目录，禁止符号链接')
        continue
      }
      if (entry.name === '.gitkeep' || (dir === archive && /^AGENTS(?:\.[a-z]{2,3}(?:-[a-z0-9]{2,8})*)?\.md$/.test(entry.name))) continue
      found.add(path)
      if (!primaryPath(path)) problem(path,'归档文件路径无效')
      if (!Object.hasOwn(seals,path)) problem(path,'归档文件未列入清单')
      else if (hash(readFileSync(join(root,path))) !== seals[path]) problem(path,'归档内容已变更，sha256 不符')
    }
  }
  try {
    if (inspect(root,archive,true)) visit(archive)
  } catch (error) { problem(archive,error.message) }
  for (const path of Object.keys(seals)) {
    if (!found.has(path)) problem(path,'清单中的归档文件缺失')
  }
  return {bytes,seals,base,report:{ok:!issues.length,files:found.size,issues}}
}

// Seals bind the files present at archival time, independent of later changes
// to docs.languages. checkNotes owns note structure and lifecycle validation.
export function checkArchive(root, policy, {base} = {}) {
  return verify(root,base).report
}

// The temporary manifest also serializes writers. Publish it last, so an
// interrupted write cannot turn a partial group into a valid archive.
function publish(root, group, previous, content) {
  const undo = []
  function create(path, data, mode) {
    if (inspect(root,path)) throw Error('文件已存在 ' + path)
    const file = join(root,path)
    const fd = openSync(file,'wx',mode)
    undo.push(() => unlinkSync(file))
    try { writeFileSync(fd,data) } finally { closeSync(fd) }
  }
  try {
    create(temp,content,0o644)
    for (const path of [archive,posix.dirname(group[0].target)]) {
      if (inspect(root,path,true)) continue
      const dir = join(root,path)
      mkdirSync(dir)
      undo.push(() => rmdirSync(dir))
    }
    for (const {target,data,mode} of group) create(target,data,mode)
    for (const {source,original,mode} of group) {
      const file = join(root,source)
      if (!inspect(root,source) || !readFileSync(file).equals(original)) throw Error('归档前原文已变更 ' + source)
      unlinkSync(file)
      undo.push(() => writeFileSync(file,original,{flag:'wx',mode}))
    }
    const file = join(root,manifest)
    const staged = join(root,temp)
    if (previous) {
      if (!inspect(root,manifest) || !previous.equals(readFileSync(file))) throw Error('归档清单已变更')
      renameSync(staged,file)
    } else {
      linkSync(staged,file)
      undo.push(() => unlinkSync(file))
      unlinkSync(staged)
    }
  } catch (error) {
    const errors = []
    for (const restore of undo.reverse()) {
      try { restore() } catch (failure) { errors.push(failure.message) }
    }
    if (errors.length) throw Error(error.message + '，回滚未完成 ' + errors.join('，'))
    throw error
  }
}

function requireValid(issues) {
  if (issues.length) throw Error(issues.map(({path,message}) => path + ' ' + message).join('\n'))
}

export function archiveNote(root, policy = docPolicy(), source, {dryRun = false} = {}) {
  const path = typeof source === 'string' && /^\.agents\/notes\/implemented\/([^/]+)\/([^/]+)$/.exec(source)
  const name = path && noteFilename.exec(path[2])
  const date = new Date().toISOString().slice(0,10)
  if (!name || name[3] || !noteCategories.includes(path[1]) || !validNoteDate(name[1]) || name[1] > date) {
    throw Error('请指定已实施的笔记主文 .agents/notes/implemented/<分类>/YYYY-MM-DD-主题.md')
  }
  const {bytes,seals,base,report} = verify(root)
  requireValid(report.issues)
  if (inspect(root,temp)) throw Error('归档清单正在写入 ' + temp)
  const previous = base && readNoteBaseline(root,base)
  const stem = source.slice(0,-3)
  const sources = [source,...policy.languages.filter(tag => tag !== policy.primary).map(tag => stem + '.' + tag + '.md')]
  if (previous && [...previous.keys()].some(path => path.startsWith(stem + '.') && !sources.includes(path))) {
    throw Error('归档必须保留 Git 基线的全部译本 ' + source)
  }
  const dir = posix.dirname(source)
  if (!inspect(root,dir,true)) throw Error('缺少笔记目录 ' + dir)
  const members = readdirSync(join(root,dir)).filter(file => file.startsWith(posix.basename(stem) + '.') && file.endsWith('.md'))
  if (members.length !== sources.length || sources.some(file => !members.includes(posix.basename(file)))) {
    throw Error('笔记须按项目语言配置整组归档，存在缺失或多余的主文或译本 ' + source)
  }
  const group = sources.map(source => {
    const target = source.replace(implemented,archive)
    if (inspect(root,target)) throw Error('归档目标已存在 ' + target)
    const info = inspect(root,source)
    if (!info || info.size > 1024 * 1024) throw Error('笔记缺失或超限 ' + source)
    const original = readFileSync(join(root,source))
    if (!isUtf8(original) || original.includes(0)) throw Error('笔记须为 UTF-8 文本 ' + source)
    const text = original.toString()
    if (previous && previous.get(source) !== text) throw Error('仅能归档与 Git 基线完全一致的已实施笔记 ' + source)
    requireValid(checkNoteFormat(text,'implemented',name[1]).map(message => ({path:source,message})))
    const data = Buffer.from(archiveNoteText(text,date))
    if (data.length > 1024 * 1024) throw Error('归档后文件超限 ' + target)
    seals[target] = hash(data)
    return {source,target,data,original,mode:info.mode}
  })
  requireValid(checkDocChanges(root,policy,sources).issues)
  requireValid(checkNoteLinks(root,sources))
  const files = Object.fromEntries(Object.keys(seals).sort().map(path => [path,seals[path]]))
  if (!dryRun) publish(root,group,bytes,JSON.stringify({version:1,files},null,2) + '\n')
  return {ok:true,dryRun,date,files:group.map(({source,target}) => ({source,target})),manifest}
}
