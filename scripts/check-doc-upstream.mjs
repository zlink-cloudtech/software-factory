// Compare committed objects only. Never run scripts, filters or hooks from the checkout.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const pinned = 'a27af8b2726eccfcbdbffc1c79b5100248bb81bc'
const anchors = [
  'docs/AGENTS.md','docs/i18n/README.md','.agents/notes/README.md','.agents/notes/AGENTS.md',
  '.agents/notes/implemented/AGENTS.md','.agents/notes/archived/AGENTS.md','.agents/notes/archived/manifest.json',
  '.agents/skills/dsh-doc-writing/SKILL.md','.agents/skills/dsh-archive-agent-notes/SKILL.md',
  '.agents/skills/dsh-doc-writing/references/metadata-links-i18n.md',
  '.agents/skills/dsh-doc-writing/references/structure-hierarchy.md',
  '.agents/skills/dsh-translate-docs/SKILL.md','scripts/agent-note-tree.ts','scripts/verify-md-links.ts',
  'scripts/verify-repository-references.ts','scripts/verify-repository-references.spec.ts',
  'scripts/verify-public-repository-links.ts','scripts/verify-public-repository-links.spec.ts',
  'scripts/verify-doc-ownership.ts','scripts/verify-doc-ownership.spec.ts',
  'scripts/verify-agent-note-classification.ts','scripts/verify-agent-note-format.ts',
  'scripts/archived-agent-notes.ts','scripts/archived-agent-notes.spec.ts','scripts/verify-archived-agent-notes.ts'
]
const paths = [
  'AGENTS.md','docs/AGENTS.md','docs/i18n','.agents/notes',
  ...['doc','note','prose','public-content','translation'].map(key => ':(glob).agents/skills/*' + key + '*/**'),
  ...['agent-note','doc-','markdown','md-link','md-wrap','repository-references','public-repository-links','translation'].map(key => ':(glob)scripts/**/*' + key + '*'),
  'scripts/fixtures/translation-prompt','scripts/snapshots/translation-prompt*'
]

export function compareDocs(checkout,target,base = pinned) {
  const env = {...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_NO_REPLACE_OBJECTS:'1'}
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key]
  function git(...args) {
    try {
      return execFileSync('git',args,{cwd:checkout,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:32*1024*1024})
    } catch {
      throw Error('无法读取本地 Git 对象，请检查仓库根目录、基线与目标提交的完整历史（' + args[0] + '）')
    }
  }

  if (!checkout || git('rev-parse','--show-prefix').trim()) throw Error('请指定上游仓库根目录')
  target ??= git('rev-parse','--verify','HEAD').trim()
  for (const sha of [base,target]) {
    if (!/^[0-9a-f]{40}$/.test(sha) || git('cat-file','-t',sha).trim() !== 'commit') throw Error('请使用完整的 Git 提交 SHA')
  }
  function missing(sha) {
    const files = new Set(git('ls-tree','-r','-z','--name-only',sha,'--',...anchors).split('\0'))
    return anchors.filter(path => !files.has(path))
  }
  const range = base + '...' + target
  const [left,right] = git('rev-list','--count','--left-right',range).trim().split(/\s+/).map(Number)
  const relation = left && right ? 'diverged' : left ? 'behind' : right ? 'ahead' : 'same'
  const shallow = git('rev-parse','--is-shallow-repository').trim() === 'true'
  const commits = {baseOnly:[],targetOnly:[]}
  for (const line of git('rev-list','--left-right',range,'--',...paths).split('\n')) {
    if (line) commits[line.startsWith('<') ? 'baseOnly' : 'targetOnly'].push(line.slice(1))
  }

  // A rename crossing the scope boundary should still surface as an addition
  // or deletion. NUL fields preserve tabs, non-ASCII and newlines in filenames.
  const fields = git('diff','--no-ext-diff','--no-textconv','--no-renames','--name-status','-z',
    base,target,'--',...paths).split('\0')
  const changes = []
  for (let i = 0; i < fields.length - 1; i += 2) changes.push({status:fields[i],path:fields[i+1]})
  return {base,target,relation,shallow,missing:{base:missing(base),target:missing(target)},commits,changes}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (!args[0] || args.length > 2) throw Error('用法 node scripts/check-doc-upstream.mjs <dsh-checkout> [full-SHA]')
    console.log(JSON.stringify(compareDocs(...args),null,2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
