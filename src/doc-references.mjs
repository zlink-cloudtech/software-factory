import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { docPolicy } from './doc-policy.mjs'

const manifest = 'docs/.factory-pages.json'
const entries = /^(README|AGENTS)\.md$/
const index = /^docs\/(?:.*\/)?(?:README|index)\.md$/
const key = label => label.trim().replace(/\s+/g,' ').toLowerCase()

// Keep source lines for diagnostics. Omit examples before discovering links,
// IDs or headings. Inline code in a heading still contributes rendered text.
function markdown(path, text, issues) {
  const anchors = new Set(), counts = new Map(), code = []
  const links = [], definitions = new Map(), uses = []
  let fence, comment, previous, h1 = 0, h2 = 0, ordered = false
  function visible(s) {
    return s.replace(/<[^>]*>/g,'').replace(/(?<!\w)(_{1,3})(?!_)(.+?)\1(?!\w)/g,'$2')
      .replace(/\0(\d+)\0/g, (_, i) => code[i])
  }
  function heading(level, title) {
    const rendered = visible(title).trim()
    if (!rendered) return
    if (level === 1) h1++
    if (level === 2) h2++
    const base = rendered.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu,'').replaceAll(' ','-')
    let slug = base, n = counts.get(base) ?? 0
    while (counts.has(slug)) slug = base + '-' + ++n
    counts.set(base,n)
    counts.set(slug,0)
    anchors.add(slug)
  }

  // A list's content column is the origin for its children, including
  // four-space code blocks. Keep outer columns when visiting a sibling.
  const columns = [0]
  function listContent(raw) {
    if (!raw.trim()) return ''
    const expanded = raw.replace(/^[ \t]+/, prefix => {
      let width = 0
      for (const char of prefix) width += char === '\t' ? 4 - width % 4 : 1
      return ' '.repeat(width)
    })
    const indent = expanded.length - expanded.trimStart().length
    while (columns.at(-1) > indent) columns.pop()
    let s = expanded.slice(columns.at(-1))
    const item = /^ {0,3}([-+*]|\d{1,9}[.)])([ \t]+|$)/.exec(s)
    if (item) {
      if (item[1].length > 1) ordered = true
      const padding = item[2].length
      const width = item[0].length - padding + (padding > 4 ? 1 : padding || 1)
      columns.push(columns.at(-1) + width)
      s = s.slice(width)
    }
    return s
  }

  const lines = text.replaceAll('\r','').split('\n')
  const front = lines[0] === '---' ? lines.indexOf('---',1) : -1
  for (let i = front + 1; i < lines.length; i++) {
    const line = i + 1
    let s = lines[i].replace(/^(?: {0,3}> ?)+/,'')
    if (fence) {
      if (fence.test(s)) fence = undefined
      continue
    }
    if (!comment) s = listContent(s)
    const marker = !comment && /^ {0,3}(`{3,}(?!.*`)|~{3,})/.exec(s)?.[1]
    if (marker) {
      fence = new RegExp('^\\s*' + marker[0] + '{' + marker.length + ',}\\s*$')
      previous = undefined
      continue
    }
    if (!comment && /^(?: {4}|\t)/.test(s)) {
      previous = undefined
      continue
    }
    if (comment) {
      const end = s.indexOf('-->')
      if (end < 0) continue
      comment = false
      s = s.slice(end+3)
    }
    s = s.replace(/<!--[\s\S]*?(?:-->|$)|(?<![\\`])(`+)(?!`)(.+?)\1(?!`)/g, (match,ticks,raw) => {
      if (ticks) return '\0' + (code.push(raw)-1) + '\0'
      comment = !match.endsWith('-->')
      return ''
    })
    // A definition or an inline destination may start on the following line.
    if (/^(?: {0,3}\[[^[\]]+\]:|.*\]\()\s*$/.test(s) && lines[i+1]?.trim()) s += ' ' + lines[++i].trim()
    if (s.includes('](') && /^\s*\)/.test(lines[i+1] ?? '')) s += lines[++i]
    const def = /^ {0,3}\[([^[\]]+)\]:\s*(?:<([^>]+)>|(\S+))/.exec(s)
    if (def) {
      const link = {target:def[2] ?? def[3],line, navigation:false}
      links.push(link)
      if (!definitions.has(key(def[1]))) definitions.set(key(def[1]),link)
      previous = undefined
      continue
    }
    for (const tag of s.matchAll(/<(a|img)\s+([^>]+)>/gi)) {
      for (const attr of tag[2].matchAll(/(?:^|\s)(href|src|id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
        const value = attr[2] ?? attr[3] ?? attr[4]
        if (/^(id|name)$/i.test(attr[1])) anchors.add(value)
        else links.push({target:value,line,navigation:tag[1].toLowerCase() === 'a'})
      }
    }
    const inline = /(?<!\\)(!?)\[([^[\]]*)\]\(\s*(?:<([^>]+)>|((?:[^\s()\\]|\\.|[(][^()]*[)])+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g
    function capture(_, image, label, angle, url) {
      links.push({target:angle ?? url,line,label:visible(label),navigation:!image})
      return label
    }
    // A linked badge has a second, outer destination.
    s = s.replace(inline,capture).replace(inline,capture)
    s = s.replace(/(?<!\\)(!?)\[([^[\]]*)\](?:\[([^[\]]*)\])?/g, (_,image,label,id) => {
      uses.push({key:key(id || label),line,explicit:id !== undefined,image})
      return label
    })
    const atx = /^ {0,3}(#{1,6})\s+(.+)/.exec(s)
    if (atx) heading(atx[1].length,atx[2].replace(/\s+#+\s*$/,''))
    else if (previous && /^ {0,3}(=+|-+)\s*$/.test(s)) heading(s.trim()[0] === '=' ? 1 : 2,previous)
    previous = atx ? undefined : s.trim()
  }
  for (const use of uses) {
    const def = definitions.get(use.key)
    if (def && !use.image) def.navigation = true
    if (!def && use.explicit) issues.push({path,message:'第 ' + use.line + ' 行缺少引用定义 ' + use.key})
  }
  return {anchors,links,h1,h2,ordered}
}

// Resolve as a repository URL, never as an OS absolute path. Keep the
// uncollapsed route to check symlinks even in e.g. alias/../guide.md.
function resolveLinks(from, links, issues) {
  const result = []
  for (const {target,line,navigation,label} of links) {
    const problem = message => issues.push({path:from,message:'第 ' + line + ' 行' + message + ' ' + target.split('?')[0]})
    if (/^(?:\/\/|(?!file:|[a-z]:[\\/])[a-z][a-z0-9+.-]*:)/i.test(target)) continue
    const hash = target.indexOf('#')
    let url, anchor
    try {
      url = decodeURIComponent(target.split(/[?#]/,1)[0].replace(/\\([()])/g,'$1'))
      anchor = hash < 0 ? '' : decodeURIComponent(target.slice(hash+1))
    } catch {
      problem('链接编码无效')
      continue
    }
    const route = url ? posix.dirname(from) + '/' + url : from
    const path = posix.normalize(route).replace(/\/$/,'')
    if (/^(?:\/|file:|[a-z]:)|[\\\0]/i.test(url) || path === '..' || path.startsWith('../')) {
      problem('本地链接须用仓库内的相对路径')
      continue
    }
    if ((!/\.md$/i.test(path) && /^L\d+(?:-L?\d+)?$/.test(anchor)) ||
        /(?:^|\/)[^/\s:]+\.[a-z0-9]+:\d+(?:-\d+)?(?::\d+)?$/i.test(label)) problem('本地链接不可引用行号')
    result.push({path,line,target,anchor,route,navigation,problem})
  }
  return result
}

export function localLinks(path, text, issues = []) {
  return resolveLinks(path,markdown(path,text,issues).links,issues)
    .map(({path,line,target,route}) => ({path,line,target,route}))
}

// Check every component before reading or walking. Never use a directory
// symlink as a starting point, including .agents and .agents/notes.
function repository(root, issues, languageOf) {
  const docs = new Map(), pages = new Map()
  function stat(route, problem) {
    let file = root, info
    try {
      for (const part of route.split('/')) {
        if (info && !info.isDirectory()) return
        file = join(file,part)
        info = lstatSync(file,{throwIfNoEntry:false})
        if (!info) return
        if (info.isSymbolicLink()) {
          problem('文档路径不可经过符号链接')
          return
        }
      }
      return info
    } catch {
      problem('无法检查文档路径')
    }
  }
  function read(path, info) {
    if (info.isFile() && info.size <= 1024 * 1024) {
      try { return readFileSync(join(root,path),'utf8') } catch {
        issues.push({path,message:'文档无法读取'})
        return ''
      }
    }
    issues.push({path,message:'文档不是普通文件或超过 1 MiB'})
    return ''
  }
  function parse(path, info, source = false) {
    if (!docs.has(path)) docs.set(path,markdown(path,read(path,info),source ? issues : []))
    return docs.get(path)
  }
  function walk(path) {
    const info = stat(path || '.',message => issues.push({path,message}))
    if (info?.isDirectory()) {
      let names
      try { names = readdirSync(join(root,path)).sort() } catch {
        issues.push({path,message:'无法读取文档目录'})
        return
      }
      for (const name of names) {
        if (!path && !entries.test(languageOf(name).source) && !['docs','.agents'].includes(name)) continue
        if (path === '.agents' && name !== 'notes') continue
        if (path === '.agents/notes' && !entries.test(languageOf(name).source) &&
            !['proposed','implemented','rejected'].includes(name)) continue
        walk(path ? path + '/' + name : name)
      }
    } else if (info && path.endsWith('.md')) pages.set(path,parse(path,info,true))
  }
  walk('')
  return {pages,stat,parse,read}
}

function pageTypes(repo, graph, languageOf, issues) {
  const {pages,stat,read} = repo
  const problem = message => issues.push({path:manifest,message})
  const info = stat(manifest,problem)
  if (!info) return
  let types
  try {
    types = JSON.parse(read(manifest,info))
    if (!types || typeof types !== 'object' || Array.isArray(types)) throw Error()
  } catch {
    return problem('文档清单应为从主文路径到 tutorial 或 reference 的 JSON 对象')
  }
  const owned = new Map(), reachable = new Set()
  for (const [path,page] of pages) {
    const {source,language} = languageOf(path)
    if (/^(?:README|AGENTS|docs\/(?:README|index|AGENTS))\.md$/.test(source)) reachable.add(path)
    if (source !== 'README.md' && (!source.startsWith('docs/') || source.endsWith('/AGENTS.md'))) continue
    owned.set(path,{source,language})
    const type = types[source]
    if (!['tutorial','reference'].includes(type)) {
      issues.push({path,message:'请在 ' + manifest + ' 登记主文 ' + source + ' 的类型 tutorial 或 reference'})
    }
    if (page.h1 !== 1) issues.push({path,message:'人读文档应有且只有一个一级标题'})
    if (type === 'tutorial' && !page.ordered && page.h2 < 2)
      issues.push({path,message:'教程需用有序列表或多个二级标题组织步骤'})
  }
  for (const path of Object.keys(types)) {
    if (owned.get(path)?.source !== path) problem('清单只能登记现有的人读主文 ' + path)
  }
  // Traverse only rendered navigation. A disconnected cycle or a language
  // switch back to the same page cannot take the place of an incoming link.
  for (const path of reachable) for (const child of graph.get(path) ?? []) reachable.add(child)
  for (const [path,{source,language}] of owned) {
    if (!reachable.has(path)) issues.push({path,message:'孤页，缺少从文档入口可达的入链'})
    if (!index.test(source)) continue
    const dir = posix.dirname(source)
    for (const [child,other] of owned) {
      if (language !== other.language || index.test(other.source) && posix.dirname(other.source) === dir) continue
      const parent = posix.dirname(other.source)
      if ((parent === dir || (index.test(other.source) && posix.dirname(parent) === dir)) && !graph.get(path).has(child))
        issues.push({path,message:'索引缺少直属子页链接 ' + child})
    }
  }
}

export function checkReferences(root, policy = docPolicy()) {
  const issues = [], graph = new Map()
  const {primary,languages} = policy
  function languageOf(path) {
    const tag = /\.([^.\/]+)\.md$/.exec(path)?.[1]
    if (!tag || !languages.includes(tag) && !['en','zh'].includes(tag)) return {source:path,language:primary}
    return {source:path.slice(0,-tag.length-4) + '.md',language:tag}
  }
  const repo = repository(root,issues,languageOf)
  for (const [from,page] of repo.pages) {
    const edges = new Set()
    graph.set(from,edges)
    const origin = languageOf(from)
    for (const link of resolveLinks(from,page.links,issues)) {
      const {route,path,anchor,problem} = link
      const count = issues.length
      const info = repo.stat(route,problem)
      if (!info) {
        if (count === issues.length) problem('链接目标不存在')
        continue
      }
      if (!path.endsWith('.md') || !info.isFile()) continue
      if (anchor && !repo.parse(path,info).anchors.has(anchor)) problem('链接锚点不存在')
      const {source} = languageOf(path)
      if (origin.source === source) continue
      const same = origin.language === primary ? source : source.slice(0,-3) + '.' + origin.language + '.md'
      if (same !== path && repo.stat(same,problem)?.isFile()) {
        problem('请链接同语言页面 ' + same + '，当前为')
        continue
      }
      if (link.navigation && repo.pages.has(path)) edges.add(path)
    }
  }
  pageTypes(repo,graph,languageOf,issues)
  return {ok:issues.length === 0,files:repo.pages.size,issues}
}
