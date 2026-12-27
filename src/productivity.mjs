import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const acceptance = Object.freeze({
  software: '按项目验收条件交付软件。',
  skill: '生产力分支要求变更 <name>/SKILL.md，包含与目录同名的 name、非空 description 和正文。提供触发与不触发示例，核实引用文件。',
  mcp: '生产力分支要求变更 JS/TS/Python 的 MCP 服务、工具或资源注册代码，以及含断言的独立离线测试文件。验证正常输入、错误和权限边界，使用模拟依赖，禁止使用真实凭证。',
  readme: '变更 README.md，提供一级标题和非空正文。复核安装、快速开始、链接与实际命令。',
})
const guide = { skill: 'skill-creator', mcp: 'mcp-builder', readme: 'readme-creator' }

export function ticketKind(kind = 'software') {
  if (typeof kind !== 'string' || !Object.hasOwn(acceptance, kind)) throw Error('无效的工单类型 --kind，支持 software、skill、mcp、readme')
  return kind
}

// Isolated worktrees need not contain the ignored, project-local installation.
function skillPath(root, runner, name) {
  const relative = ['skills', 'factory-' + name, 'SKILL.md']
  if (['codex','dsh','orca'].includes(runner)) {
    let directory = root
    const parts = ['.factory','tools',runner,...relative]
    if (parts.every((part, i) => {
      directory = join(directory, part)
      const stat = lstatSync(directory, { throwIfNoEntry: false })
      return i === parts.length - 1 ? stat?.isFile() : stat?.isDirectory()
    })) return directory
  }
  return join(fileURLToPath(new URL('../', import.meta.url)), ...relative)
}

export function deliveryPrompt(root, runner, kind) {
  const type = ticketKind(kind)
  const names = ['docs', ...(guide[type] ? [guide[type]] : [])]
  return [
    acceptance[type],
    '按本岗位职责规划、实施或独立核验这些条件，静态检查不能代替项目测试。核对文档影响与过时决策，遵守工单范围和读写权限。技能仅供只读参考，不执行附带脚本，无法读取时注明缺口。',
    ...names.map(name => skillPath(root, runner, name)),
  ].join('\n')
}

function hasSkill(file, text) {
  const header = /^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(text)
  if (!header || !header[2].trim()) return false
  const name = /^name:[ \t]*['"]?([a-z0-9-]+)['"]?[ \t]*$/m.exec(header[1])?.[1]
  const description = /^description:(?=[ \t]|$)([^\n]*(?:\n[ \t]+[^\n]*)*)/m.exec(header[1])?.[1]
  return name === file.split('/').at(-2) && Boolean(description && /[\p{L}\p{N}]/u.test(description.replace(/[ \t]+#.*$/gm, '')))
}

function hasReadme(text) {
  const visible = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  let fence
  for (const line of visible.split('\n')) {
    if (fence) {
      if (fence.test(line)) fence = undefined
      continue
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) fence = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}[ \\t]*$')
    else if (/^ {0,3}#[ \t]+\S/.test(line)) return Boolean(visible.replace(/^ {0,3}#+.*$/gm, '').trim())
  }
  return false
}

// Skip literals and comments in source order so comment markers inside
// quotes (and quotes inside comments) cannot hide the next statement.
function codeOnly(text, python) {
  let code = ''
  for (let i = 0; i < text.length;) {
    const ch = text[i]
    if (python ? ch === '#' : text.startsWith('//', i)) {
      const end = text.indexOf('\n', i)
      if (end < 0) break
      i = end
    } else if (!python && text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) break
      i = end + 2
      code += ' '
    } else if (ch === '"' || ch === "'" || (!python && ch === '`')) {
      const quote = python && text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch
      i += quote.length
      while (i < text.length && !text.startsWith(quote, i)) i += text[i] === '\\' ? 2 : 1
      i += quote.length
      code += '0'
    } else code += text[i++]
  }
  return code
}

// Static evidence, not a parser or a substitute for the project's configured
// tests and independent review. Only count changed, non-binary regular blobs.
export function inspectDelivery(kind, changed, readBlob) {
  const evidence = {}
  for (const {file,blob} of changed) {
    if (/(?:^|\/)(?:node_modules|\.venv)\//i.test(file)) continue
    if (kind === 'skill' && !file.endsWith('/SKILL.md')) continue
    if (kind === 'readme' && !/(?:^|\/)README\.md$/i.test(file)) continue
    if (kind === 'mcp' && !/\.(?:[cm]?[jt]s|py)$/.test(file)) continue
    const text = readBlob(blob).replaceAll('\r\n','\n').trim()
    if (!text || text.includes('\0')) continue
    if (kind === 'skill' && hasSkill(file, text)) evidence.skill = file
    if (kind === 'readme' && hasReadme(text)) evidence.readme = file
    if (kind === 'mcp') {
      const python = file.endsWith('.py')
      const code = codeOnly(text, python)
      if (/(?:^|\/)(?:__tests__|tests?)\/|(?:^|[./_-])(?:test|spec)[._-]/i.test(file)) {
        if ((python && /\bassert[ \t]+\S/.test(code)) ||
            /\b(?:assert(?:\.\w+)?|assert[A-Z]\w*|expect|raises)\s*\(/.test(code)) evidence.test = file
      } else if (/\b(?:FastMCP|McpServer|registerTool|registerResource|setRequestHandler|tool|resource)\s*\(/.test(code)) {
        evidence.server = file
      }
    }
    if (evidence[kind] || (evidence.server && evidence.test)) break
  }
  const ok = Boolean(evidence[kind] || (evidence.server && evidence.test))
  return {kind,ok,evidence,requirement:acceptance[kind]}
}
