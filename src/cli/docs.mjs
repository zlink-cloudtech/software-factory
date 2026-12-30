import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { structure } from './markdown.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const pages = ['README', 'docs/architecture', 'docs/quality-and-testing', 'docs/guide/README', 'docs/operations']

export function context() {
  const references = ['AGENTS.md', 'README.md', 'docs/architecture.md', 'docs/quality-and-testing.md',
    'docs/guide/README.md', 'docs/operations.md'].filter(file => existsSync(file))
  return {
    ok: true, references,
    gaps: ['仅列出当前目录的本地文档入口。需求和验收条件由 DSH 会话提供，未接入远端知识库。']
  }
}

const anchors = text => [...text.matchAll(/<a id="([^"]+)"/g)].map(m => m[1])

function links(base, file, text, issues) {
  text = text.replace(/^\x60\x60\x60[^\n]*\n[\s\S]*?^\x60\x60\x60$/gm, '')
  for (const match of text.matchAll(/\]\(([^()\s]+)\)|(?:href|src)="([^"]+)"/g)) {
    const target = match[1] ?? match[2]
    if (/^https?:\/\//.test(target)) continue
    try {
      const [path, anchor] = target.split('#')
      const dest = realpathSync(path ? resolve(dirname(join(base, file)), decodeURIComponent(path)) : join(base, file))
      const rel = relative(base, dest)
      if (rel === '..' || rel.startsWith('..' + sep) || !lstatSync(dest).isFile() || !lstatSync(dest).size) throw Error()
      if (path && dest !== resolve(dirname(join(base, file)), decodeURIComponent(path))) throw Error()
      if (anchor && !anchors(readFileSync(dest, 'utf8')).includes(anchor)) throw Error()
    } catch { issues.push(file + ' → ' + target) }
  }
}

// The public, bilingual manual ships with the package. Repository instructions
// and historical maintenance notes are outside this reader-facing set.
export function checkDocs(base = root) {
  base = realpathSync(base)
  const issues = []
  const names = new Set(pages)
  for (const path of readdirSync(join(base, 'docs'), { recursive: true })) {
    if (path.endsWith('.md') && !/^AGENTS(?:\.en)?\.md$/.test(path)) names.add('docs/' + path.replace(/(?:\.en)?\.md$/, ''))
  }
  for (const name of names) {
    let source
    for (const suffix of ['.md', '.en.md']) {
      const file = name + suffix
      let text
      try {
        const path = join(base, file)
        if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw Error()
        text = readFileSync(path, 'utf8')
      }
      catch { issues.push(file + ' 缺少页面'); continue }
      if (!/^# \S/m.test(text) || !/^## \S/m.test(text)) issues.push(file + ' 缺少标题或正文')
      links(base, file, text, issues)
      const ids = anchors(text)
      if (new Set(ids).size !== ids.length) issues.push(file + ' 存在重复锚点')
      const shape = { ids, ...structure(text, suffix === '.md' ? 'zh' : 'en') }
      if (source) {
        const changed = Object.keys(shape).filter(key => JSON.stringify(shape[key]) !== JSON.stringify(source[key]))
        if (changed.length) issues.push(file + ' 与中文不一致 ' + changed.join(', '))
      }
      source = shape
    }
  }
  return { ok: !issues.length, pages: names.size * 2, issues }
}
