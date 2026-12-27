// 文档治理回归：离线核对受治理 Markdown 的相对链接目标，以及活动决策笔记的路径与状态行。
// 只读仓库文件，不依赖 git、当前时间、用户私有文件或工作目录。不扫描 acceptance/factory/archived 证据与冻结目录。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkDocs } from '../src/doc-check.mjs'
import { docPolicy } from '../src/doc-policy.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const NOTES = '.agents/notes'
const DECISION_STATES = ['proposed', 'implemented', 'rejected', 'archived']
const ACTIVE_STATES = ['proposed', 'implemented', 'rejected']
const CATEGORIES = ['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing']
const NOTE_NAME = /^(\d{4})-(\d{2})-(\d{2})-(.+)\.md$/
const ENTRY_FILES = ['README.md', 'README.en.md', 'AGENTS.md', 'AGENTS.en.md']
const STATUS_VALUE = /^\s*(proposed|implemented|rejected)(?:\s*[（(].+[）)]| +[—-] +\S.*)?\s*$/

const toPosix = path => path.split('\\').join('/')

function walk(dir, visit) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, visit)
    else if (entry.isFile()) visit(path)
  }
}

/** 受治理文档：README.md、AGENTS.md、docs/ 下 Markdown、.agents/notes/ 的 README/AGENTS 与活动决策笔记。 */
function governedFiles(root) {
  const files = []
  for (const name of ENTRY_FILES) {
    if (existsSync(join(root, name))) files.push(name)
  }
  const addMd = path => {
    const rel = toPosix(path.slice(root.length).replace(/^[/\\]+/, ''))
    if (rel.endsWith('.md')) files.push(rel)
  }
  walk(join(root, 'docs'), addMd)
  for (const name of ENTRY_FILES) {
    const path = join(root, NOTES, name)
    if (existsSync(path)) addMd(path)
  }
  for (const state of ACTIVE_STATES) walk(join(root, NOTES, state), addMd)
  return [...new Set(files)].sort()
}

/** 去掉围栏代码块与行内代码，保留行号对齐，仅返回正文行。 */
function markdownBody(lines) {
  const out = []
  let fence = null
  for (const raw of lines) {
    const fenceMatch = raw.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      const closes = fenceMatch && fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.length && fenceMatch[2].trim() === ''
      if (closes) fence = null
      out.push('')
      continue
    }
    if (fenceMatch && !(fenceMatch[1][0] === '`' && fenceMatch[2].includes('`'))) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length }
      out.push('')
      continue
    }
    let text = ''
    let i = 0
    while (i < raw.length) {
      if (raw[i] === '`') {
        let n = 1
        while (raw[i + n] === '`') n++
        const ticks = '`'.repeat(n)
        const close = raw.indexOf(ticks, i + n)
        if (close !== -1 && raw[close + n] !== '`') {
          i = close + n
          continue
        }
        text += ticks
        i += n
        continue
      }
      text += raw[i++]
    }
    out.push(text)
  }
  return out
}

function stripTitle(target) {
  const m = target.match(/^(\S+)\s+["'(].*$/)
  return m ? m[1] : target
}

function isExternal(target) {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')
}

/** 返回正文中 Markdown 链接与图片目标（行内、参考式定义、参考式引用），忽略裸 URL 与行内代码。 */
function extractTargets(source) {
  const body = markdownBody(source.split('\n'))
  const targets = []
  const definitions = new Map()
  const definitionLines = new Set()
  for (let n = 0; n < body.length; n++) {
    const def = body[n].match(/^\s{0,3}\[([^\]]+)\]:\s*(<[^>]*>|\S+)(?:\s+["'(].*)?\s*$/)
    if (def) {
      const id = def[1].trim().toLowerCase()
      let target = stripTitle(def[2])
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
      definitions.set(id, { target, line: n + 1 })
      definitionLines.add(n)
    }
  }
  for (let n = 0; n < body.length; n++) {
    if (definitionLines.has(n)) continue
    const line = body[n]
    const inline = /!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+["'(][^)]*)?\)/g
    let m
    while ((m = inline.exec(line))) {
      let target = stripTitle(m[1])
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
      targets.push({ target, line: n + 1 })
    }
    const ref = /!?\[([^\]]*)\]\[([^\]]*)\]/g
    while ((m = ref.exec(line))) {
      const id = (m[2] || m[1]).trim().toLowerCase()
      const def = definitions.get(id)
      if (def) targets.push({ target: def.target, line: n + 1 })
    }
  }
  return { targets, definitions }
}

function resolveTarget(root, fromRel, rawTarget) {
  let target = rawTarget.trim()
  const hashAt = target.indexOf('#')
  const pathPart = (hashAt === -1 ? target : target.slice(0, hashAt)).split('?')[0]
  if (!pathPart) return { path: join(root, fromRel), raw: target }
  const base = dirname(join(root, fromRel))
  const resolved = pathPart.startsWith('/') ? join(root, pathPart.slice(1)) : join(base, pathPart)
  return { path: resolved, raw: target }
}

/** 核对所有受治理文档的相对链接目标存在。 */
function checkLinks(root) {
  const failures = []
  for (const rel of governedFiles(root)) {
    const source = readFileSync(join(root, rel), 'utf8')
    const { targets } = extractTargets(source)
    for (const { target, line } of targets) {
      if (!target || isExternal(target) || target.startsWith('#')) continue
      const resolved = resolveTarget(root, rel, target)
      if (!existsSync(resolved.path)) failures.push(`${rel}:${line}: 链接目标不存在 ${target}`)
    }
  }
  return failures
}

/** 校验活动决策笔记：路径状态/分类/日期/文件名与状态行。 */
function checkDecisionNotes(root, now = new Date()) {
  const problems = []
  const base = join(root, NOTES)
  if (!existsSync(base)) return problems
  const visit = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(path)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      const rel = toPosix(path.slice(root.length).replace(/^[/\\]+/, ''))
      const rest = rel.slice(NOTES.length + 1)
      const parts = rest.split('/')
      const [state] = parts
      if (!DECISION_STATES.includes(state)) continue
      if (state === 'archived' || (parts.length === 2 && /^AGENTS(?:\.en)?\.md$/.test(entry.name))) continue
      if (parts.length !== 3) {
        problems.push(`${rel}: 活动决策笔记应在 .agents/notes/<状态>/<分类>/<文件>.md 下`)
        continue
      }
      const [, category, name] = parts
      if (!CATEGORIES.includes(category)) problems.push(`${rel}: 分类 ${category} 不在六种分类内`)
      const english = name.endsWith('.en.md')
      const named = name.replace(/\.en\.md$/, '.md').match(NOTE_NAME)
      if (!named) {
        problems.push(`${rel}: 文件名应为 yyyy-mm-dd-主题.md`)
      } else {
        const [, year, month, day] = named
        const time = Date.UTC(Number(year), Number(month) - 1, Number(day))
        const date = new Date(time)
        if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month) || date.getUTCDate() !== Number(day)) {
          problems.push(`${rel}: 日期 ${year}-${month}-${day} 不是有效日期`)
        } else if (time > now.getTime()) {
          problems.push(`${rel}: 文件名日期 ${year}-${month}-${day} 晚于当前时间`)
        }
      }
      const lines = readFileSync(path, 'utf8').split('\n')
      const title = english ? '# Note: ' : '# 笔记：'
      const prefix = english ? 'Status:' : '状态：'
      if (!lines[0].startsWith(title) || !lines[0].slice(title.length).trim())
        problems.push(`${rel}: 首行应为 “${title}<标题>”`)
      const statusLine = lines.find(line => line.startsWith(prefix))
      if (!statusLine) {
        problems.push(`${rel}: 缺少状态行`)
      } else {
        const match = statusLine.slice(prefix.length).match(STATUS_VALUE)
        if (!match) problems.push(`${rel}: 状态行格式不正确：${statusLine}`)
        else if (match[1] !== state) problems.push(`${rel}: 状态行 ${match[1]} 与所在目录 ${state} 不一致`)
      }
    }
  }
  visit(base)
  return problems
}

test('本项目以中文为主文，英文译本齐全且结构一致', () => {
  const policy = docPolicy(JSON.parse(readFileSync(join(ROOT, '.factory/config.json'), 'utf8')))
  assert.equal(policy.primary, 'zh')
  assert.ok(policy.languages.includes('en'))
  assert.deepEqual(checkDocs(ROOT, policy).issues, [])
})

test('受治理文档的相对 Markdown 链接目标存在', () => {
  assert.deepEqual(checkLinks(ROOT), [])
})

test('受治理文档不含围栏代码中的链接，提取只保留真实链接', () => {
  const source = [
    '# 标题',
    '正文 [链接](../docs/operations.md) 与 `[示例](missing.md)` 与 ![图](https://example.com/a.png)',
    '```markdown',
    '[示例](missing.md)',
    '```',
    '参考 [目标][ops] 与 [空][]',
    '',
    '[ops]: ../docs/operations.md',
    '[空]: missing-ref.md',
  ].join('\n')
  const targets = extractTargets(source).targets.map(t => t.target)
  assert.deepEqual(targets, ['../docs/operations.md', 'https://example.com/a.png', '../docs/operations.md', 'missing-ref.md'])
})

test('活动决策笔记路径、分类、日期、文件名与状态行符合 README', () => {
  assert.deepEqual(checkDecisionNotes(ROOT), [])
})

test('决策笔记校验报告分类、日期、命名与状态行问题', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-docs-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const write = (rel, content) => {
    const path = join(base, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    return path
  }
  write(`${NOTES}/README.md`, '# 过程笔记\n\n[缺失](missing.md)\n')
  write(`${NOTES}/implemented/testing/2026-01-02-ok.md`, '# 笔记：ok\n\n状态：implemented\n')
  write(`${NOTES}/implemented/testing/2026-01-02-ok.en.md`, '# Note: OK\n\nStatus: implemented\n')
  write(`${NOTES}/proposed/testing/2026-01-02-bad.en.md`, '# 笔记：bad\n\nStatus: implemented\n')
  write(`${NOTES}/implemented/testing/2026-02-30-bad-date.md`, '# 笔记：bad\n\n状态：implemented\n')
  write(`${NOTES}/implemented/unknown/2026-01-02-bad-category.md`, '# 笔记：bad\n\n状态：implemented\n')
  write(`${NOTES}/proposed/testing/no-date.md`, '# 笔记：bad\n\n状态：implemented\n')
  write(`${NOTES}/archived/testing/2026-01-02-frozen.md`, '# 冻结\n\n状态：whatever\n')
  write(`${NOTES}/acceptance/2026-01-02-evidence.md`, '# 证据\n')
  const problems = checkDecisionNotes(base, new Date('2026-02-01T00:00:00Z'))
  assert.ok(problems.some(p => p.includes('2026-02-30-bad-date.md') && p.includes('不是有效日期')))
  assert.ok(problems.some(p => p.includes('bad-category.md') && p.includes('分类 unknown')))
  assert.ok(problems.some(p => p.includes('no-date.md') && p.includes('yyyy-mm-dd')))
  assert.ok(problems.some(p => p.includes('no-date.md') && p.includes('状态行 implemented 与所在目录 proposed 不一致')))
  assert.ok(problems.some(p => p.includes('bad.en.md') && p.includes('首行')))
  assert.ok(problems.some(p => p.includes('bad.en.md') && p.includes('状态行 implemented 与所在目录 proposed 不一致')))
  assert.ok(!problems.some(p => p.includes('ok.md') || p.includes('ok.en.md')))
  assert.ok(!problems.some(p => p.includes('frozen.md')))
  assert.ok(!problems.some(p => p.includes('evidence.md')))
  assert.deepEqual(checkLinks(base), ['.agents/notes/README.md:3: 链接目标不存在 missing.md'])
})

test('英文根入口与笔记入口均参与链接检查', t => {
  const root = mkdtempSync(join(tmpdir(), 'factory-english-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, NOTES), {recursive:true})
  const pages = ['README.en.md', 'AGENTS.en.md', NOTES + '/README.en.md', NOTES + '/AGENTS.en.md']
  for (const page of pages) writeFileSync(join(root, page), '[Missing](missing.md)\n')
  assert.deepEqual(checkLinks(root), pages.sort().map(page => page + ':1: 链接目标不存在 missing.md'))
})
