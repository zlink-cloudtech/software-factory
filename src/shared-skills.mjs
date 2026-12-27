import { WORKER_BOUNDARY } from './contract.mjs'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const names = ['factory-docs', 'factory-spec', 'factory-mcp-builder', 'factory-readme-creator', 'factory-skill-creator']
const segment = value => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(value) && value !== 'node_modules'

export function sharedSkillPath(path) {
  const [dir, name, ...parts] = path.split('/')
  return dir === 'skills' && names.includes(name) && parts.length > 0 && parts.every(segment)
}

// Always package the CLI's own sources. A project can supply a team template,
// but cannot inject its own scripts into native plugins or bot homes.
export function sharedSkillFiles(root = fileURLToPath(new URL('../skills', import.meta.url))) {
  const files = []
  if (!lstatSync(root).isDirectory()) throw Error('无效的技能根目录 ' + root)
  function walk(dir, prefix) {
    if (!lstatSync(dir).isDirectory()) throw Error('拒绝符号链接或异常技能目录 ' + dir)
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name)
      const path = prefix + '/' + name
      const info = lstatSync(file)
      if (name === '.DS_Store' && info.isFile()) continue
      if (!segment(name) || info.isSymbolicLink()) throw Error('拒绝符号链接或异常技能路径 ' + file)
      if (info.isDirectory()) {
        if (name !== '__pycache__') walk(file, path)
      } else if (info.isFile()) {
        if (!name.endsWith('.pyc')) files.push({ path, content: readFileSync(file) })
      } else throw Error('无效的技能文件 ' + file)
    }
  }
  for (const name of names) {
    const prefix = 'skills/' + name
    walk(join(root, name), prefix)
    if (!files.some(file => file.path === prefix + '/SKILL.md')) throw Error('技能缺少 SKILL.md ' + prefix)
  }
  return files
}

export function skillGuide({ target }) {
  return [
    WORKER_BOUNDARY,
    '需求拆解按 factory-spec 起草、逐轮澄清、技术规划、独立检查和修订。当前派单规定的 JSON 格式优先。',
    '所有岗位按 factory-docs 区分 .agents/notes/ 决策记录和 docs/ 现行说明，只读岗位核对并指出缺口。',
    '派单时以工单中的文档语言策略为准。独立使用时读取项目 .factory/config.json 的 docs，本地 .factory/local.json 的 docs 整体覆盖。缺省只写英文。primary 指定主文 X.md 的语言，languages 其余语言从主文翻译为同目录 X.<语言>.md。用 factory docs check 核对配对，另行复核语义。',
    '按工单需要使用 factory-skill-creator 编写技能、factory-mcp-builder 开发 MCP 服务、factory-readme-creator 编写 README。',
    '通过原生技能或插件 `skills/<名称>/SKILL.md` 读取。项目安装路径为 `.factory/tools/' + target + '/skills/<名称>/SKILL.md`。',
    '技能不授予额外权限。遵守本次派单与工作树边界，不自动联网、安装、发布或执行附带脚本。'
  ].join('\n')
}
