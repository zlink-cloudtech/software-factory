import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'

const defaults = { primary:'en', languages:['en'] }
const notes = /^\.agents\/notes\/(proposed|implemented|rejected)\//
const suffix = (source, language) => source.slice(0,-3) + '.' + language + '.md'

// Only configured suffixes designate translations. Ordinary dotted names such
// as docs/getting.started.md retain the entire stem.
const readme = /^README(?:\.[^.]+)?\.md$/i

function identify(path, {primary, languages}, includePackageReadmes) {
  if (!/\.md$/i.test(path) || path.includes('\\') || path.split('/').some(p => !p || p === '.' || p === '..')) return
  // A README delivery must not expand coverage to frozen notes or evidence.
  if (/^\.agents\/notes\/(archived|factory|acceptance)\//.test(path)) return
  const name = posix.basename(path)
  const scoped = path.startsWith('docs/') || notes.test(path)
  if (!scoped && !((includePackageReadmes || path === name) && readme.test(name))) return
  if (!name.endsWith('.md')) return {error:'文档扩展名请使用小写 .md'}
  if (readme.test(name) && !name.startsWith('README.')) return {error:'README 文件名请使用大写 README'}
  const marker = /\.([^.]+)\.md$/.exec(name)?.[1]
  const tag = marker?.toLowerCase()
  const tagged = tag && (languages.includes(tag) || tag === 'zh' || tag === 'en')
  const source = tagged ? path.slice(0, -marker.length-4) + '.md' : path
  if (posix.basename(source) === 'AGENTS.md') return
  if (!scoped && posix.basename(source) !== 'README.md') return
  if (tagged && marker !== tag) return {error:'语言后缀请使用小写 .' + tag + '.md'}
  // Existing translations outside the selected set need no migration. Only
  // reject them on edits. An explicit deletion of such a file is allowed.
  if (tagged && tag === primary) return {legacy:true,error:'主文不使用语言后缀，请使用 ' + source}
  if (tagged && !languages.includes(tag)) return {legacy:true,error:'未启用该译本语言 ' + tag}
  return {source}
}

function documents(root, issues) {
  const paths = []
  function visit(path) {
    const file = join(root,path)
    const info = lstatSync(file, {throwIfNoEntry:false})
    if (!info) return
    if (info.isDirectory()) {
      if (readme.test(path)) return
      const names = path === '.agents' ? ['notes'] :
        path === '.agents/notes' ? ['proposed','implemented','rejected'] : readdirSync(file).sort()
      for (const name of names) visit(path + '/' + name)
    } else if (info.isSymbolicLink()) {
      issues.push({path, message:'文档目录或文件不能是符号链接'})
    } else if (/\.md$/i.test(path) && info.isFile()) paths.push(path)
  }
  visit('docs')
  visit('.agents')
  for (const name of readdirSync(root).sort()) if (readme.test(name)) visit(name)
  return paths
}

// A changed path may not have come from a filesystem scan. Check each
// ancestor of the counterpart too, even when it is the only file read.
function reader(root,issues) {
  return path => {
    let file = root, info
    const segments = path.split('/')
    for (const segment of segments) {
      if (info && !info.isDirectory()) return
      file = join(file,segment)
      info = lstatSync(file,{throwIfNoEntry:false})
      if (!info) return
      if (info.isSymbolicLink()) {
        issues?.push({path,message:'文档目录或文件不能是符号链接'})
        return
      }
    }
    return info.isFile() && info.size <= 1024 * 1024 ? readFileSync(file,'utf8') : ''
  }
}

function columns(line) {
  const row = line.trim().replaceAll('\\|','')
  if (!row.includes('|')) return
  return row.replace(/^\||\|$/g,'').split('|')
}

// Compare Markdown structure, not prose. Language choice, translation quality,
// terminology and translated anchors still require independent review.
function structure(text, language) {
  const shape = { headings:[], blocks:[], code:[], links:[], urls:[], lists:[], tables:[] }
  let block, table, previous
  const definitions = new Map(), references = []
  const keyOf = label => label.trim().replace(/\s+/g,' ').toLowerCase()
  function link(target, kind) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) {
      shape.urls.push(kind + ':' + target)
      return
    }
    const [path] = target.split(/[?#]/,1)
    const query = target.slice(path.length).split('#',1)[0]
    const anchor = /#.+/.test(target) ? '#' : ''
    const tail = '.' + language + '.md'
    const source = path.endsWith(tail) ? path.slice(0,-tail.length) + '.md' : path
    shape.links.push(kind + ':' + (source ? posix.normalize(source) : '') + query + anchor)
  }
  for (const line of text.replaceAll('\r\n','\n').split('\n')) {
    if (block) {
      if (block.end.test(line)) block = undefined
      else block.lines.push(line)
      continue
    }
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      const [, marker, info] = fence
      block = {end:new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}\\s*$'), lines:[info.trim()]}
      table = previous = undefined
      shape.blocks.push(block.lines)
      continue
    }
    const heading = /^ {0,3}(#{1,6})(?:\s|$)/.exec(line)
    if (heading) shape.headings.push(heading[1].length)
    const prose = line.replace(/(?<![\\`])(`+)(?!`)(.+?)\1(?!`)/g, (_, ticks, raw) => {
      shape.code.push(raw)
      return 'CODE'
    })
    const item = /^\s*([-+*]|\d{1,9}[.)])(?:\s|$)/.exec(prose)
    if (item) shape.lists.push(item[1].length === 1 ? 'ul' : 'ol')
    const cells = columns(prose)
    if (!cells) table = undefined
    else if (table) table.push(cells.length)
    else if (previous && cells.every(cell => /^:?-+:?$/.test(cell.trim()))) {
      table = [previous.length,cells.length]
      shape.tables.push(table)
    }
    previous = cells

    const ref = /^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/.exec(prose)
    if (ref) {
      const address = ref[2] ?? ref[3]
      link(address,'definition')
      const key = keyOf(ref[1])
      if (!definitions.has(key)) definitions.set(key,address)
      continue
    }
    const inline = /(!?)\[[^[\]]*\]\(\s*(?:<([^>]+)>|((?:[^\s()]|\([^()]*\))+))(?:\s+"[^"]*")?\s*\)/g
    const capture = (_, image, bracketed, url) => {
      link(bracketed ?? url,image ? 'image' : 'link')
      return 'LINK'
    }
    // A linked inline image leaves a second outer link to resolve.
    const plain = prose.replace(inline,capture).replace(inline,capture)
    for (const match of plain.matchAll(/(!?)\[([^[\]]*)\](?:\[([^[\]]*)\])?/g)) {
      references.push([keyOf(match[3] || match[2]),match[1] ? 'image' : 'link'])
    }
    for (const match of plain.matchAll(/https?:\/\/[^\s<>"'，。；、！？）]+/gi)) {
      link(match[0].replace(/[.,;:!?)]+$/, ''),'url')
    }
  }
  // Definitions may follow their uses. Count each use, including shortcut and
  // collapsed references, so leaving a definition behind cannot hide a loss.
  for (const [key,kind] of references) {
    if (definitions.has(key)) link(definitions.get(key),kind)
  }
  shape.urls.sort()
  shape.code.sort()
  shape.links.sort()
  return shape
}

function meaningful(text) {
  return text?.split('\n').map(line => line.trimEnd()).filter(Boolean).join('\n')
}

function inspect(policy, paths, read, issues, options) {
  const incremental = !!options
  const changed = new Set(paths)
  const sources = new Set()
  for (const path of changed) {
    const doc = identify(path,policy,options?.includePackageReadmes)
    if (doc?.source) sources.add(doc.source)
    else if (doc?.error && (incremental ? read(path) !== undefined : !doc.legacy)) problem(path,doc.error)
  }
  const translations = policy.languages.filter(tag => tag !== policy.primary)
  const fields = {headings:'标题层级', blocks:'代码块', code:'行内代码', links:'相对链接',
    urls:'绝对链接', lists:'列表类型或项数', tables:'表格形状'}
  let files = 0
  function problem(path,message) { issues.push({path,message}) }
  function load(path) {
    const text = read(path)
    if (text === undefined) return
    files++
    if (!text.replace(/<!--[\s\S]*?(?:-->|$)/g,'').trim() || text.includes('\0')) problem(path,'文档为空、超限或不是有效文本')
    return text
  }
  function edited(path,text) {
    if (!changed.has(path)) return false
    return !options.readPrevious || meaningful(text) !== meaningful(options.readPrevious(path))
  }
  for (const source of sources) {
    const original = load(source)
    const expected = original && translations.length && structure(original,policy.primary)
    const sync = incremental && original && translations.length && edited(source,original)
    for (const language of translations) {
      const path = suffix(source,language)
      const text = load(path)
      if (original === undefined) {
        if (text !== undefined) problem(path,'译本缺少主文 ' + source)
      } else if (text === undefined) {
        problem(path,'缺少译本，主文为 ' + source)
      } else {
        if (sync && !edited(path,text)) problem(path,'主文已变更，需同步更新译本')
        if (!text || !expected) continue
        const actual = structure(text,language)
        for (const [key,label] of Object.entries(fields)) {
          if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key])) problem(path,label + '与主文不一致 ' + source)
        }
      }
    }
  }
  return {ok:issues.length === 0, files, issues}
}

export function checkDocs(root, policy = defaults) {
  const issues = []
  return inspect(policy,documents(root,issues),reader(root),issues)
}

export function checkDocChanges(root, policy = defaults, paths, options = {}) {
  const issues = []
  return inspect(policy, paths, options.read ?? reader(root,issues), issues, options)
}
