// Scaffold the .agents/notes/ decision-note tree for a project language policy.
// Pure filesystem setup: no network, no git commands and no changes to files
// the user already wrote. Every path is validated before anything is created.
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STATES = ['proposed', 'implemented', 'rejected', 'archived']
const CATEGORIES = ['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing']
const NOTES = ['.agents', 'notes']
// Languages with authored templates. Other configured languages get the
// neutral directory layout only and are reported in `unsupported`.
const TEMPLATE_LANGUAGES = ['en', 'zh']

const README = {}
const ROOT_AGENTS = {}
const STATE_AGENTS = {}

// Author note templates in both languages. Links are filled per generated
// language so each file points at the matching primary/translation page.
function buildTemplates(primary) {
  const link = (lang, rel) => {
    const dot = rel.lastIndexOf('.')
    const base = rel.slice(0, dot)
    const ext = rel.slice(dot)
    return lang === primary ? base + ext : base + '.' + lang + ext
  }
  const linkDir = (lang, dir, file) => '../' + dir + '/' + link(lang, file)
  const zh = {
    readme: (lang) => `# 过程笔记

本目录存放两类内容：决策笔记记录为什么这样做、放弃了什么、如何验证；临时证据保存复盘与验收结果。经验证且可长期复用的事实最终写入项目文档目录 \`docs/\`。

## 目录结构

\`\`\`text
.agents/notes/
  proposed/<分类>/yyyy-mm-dd-主题.md     已提出、未实施
  implemented/<分类>/yyyy-mm-dd-主题.md  已实施，随实际结果更新事实
  rejected/<分类>/yyyy-mm-dd-主题.md     已否决，仅在能防止误用时保留
  archived/<分类>/yyyy-mm-dd-主题.md     已实施且不再指导后续工作，冻结
  factory/                               factory retro --write 的复盘输出
  acceptance/                            验收记录与截图
\`\`\`

每个状态目录下的六类目录以 \`.gitkeep\` 占位，便于 Git 跟踪空目录。

- 状态：\`proposed\`、\`implemented\`、\`rejected\`、\`archived\`，准入与流转见各状态目录的规则：[proposed](${link(lang, 'proposed/AGENTS.md')})、[implemented](${link(lang, 'implemented/AGENTS.md')})、[rejected](${link(lang, 'rejected/AGENTS.md')})、[archived](${link(lang, 'archived/AGENTS.md')})。
- 分类：\`feature\`（新能力）、\`bug-fix\`（缺陷修复）、\`simplification\`（不改变行为的简化）、\`architecture\`（交付源码结构）、\`process\`（工具与流程）、\`testing\`（测试策略与设施）。
- 文件名：\`yyyy-mm-dd-主题.md\`，日期取该主题首次提出的日期。

## 何时写决策笔记

决策理由会影响以后的工作，且代码、测试和现有文档都说明不了时才写。机械改动与局部界面调整不写。同一决策已有笔记时更新它。

## 格式

\`\`\`markdown
# 笔记：<标题>

状态：proposed | implemented | rejected（一句否决理由）

## 问题
## 方案（proposed）或 决策（implemented）
## 备选方案
## 验收条件与风险（proposed）或 影响与验证（implemented）
\`\`\`

- 问题一节单独成立，不依赖方案来解释。
- 备选方案必填，写真实考虑过的方案和落选原因。
- 验证写可复核的命令、测试名或评审结论位置，并注明适用范围和缺口。
- 状态变化时移动目录，同时改状态行和对应小节；实施后从 \`proposed/\` 移到 \`implemented/\`。
- 归档只接收已实施的笔记。移到 \`archived/\` 时在状态行下加一行“归档：yyyy-mm-dd”，之后不再修改。

## 替代与检查

- 完全替代：新笔记保留旧笔记的独特理由、备选方案、影响和验证缺口，修好入链后删除或归档旧笔记。
- 部分替代：两篇都保留并互相链接，旧笔记中仍成立的事实继续维护。
- 收敛：同一决策的笔记只保留一份有效归属，重复或过时的笔记应合并、重定向或被归档，避免多个来源同时权威。

## 证据目录

\`factory/\` 与 \`acceptance/\` 中的内容是证据，不是决策，也不是当前规范。复盘只含聚合计数和固定类别，不含日志正文。证据要进入 \`docs/\`，须满足项目定义的晋升门槛，并经独立评审和人工确认。评审意见本身不能授权合并。

## 隐私

所有笔记都不写密钥、令牌、个人信息、原始模型对话、外部知识库正文、日志原文或本机私有路径。截图先脱敏。`,

    rootAgents: (lang) => `# .agents/notes/ 规则

本目录存放过程笔记：决策笔记和临时证据。目录结构、笔记格式和替代规则见 [README](${link(lang, 'README.md')})；通用写法以项目安装的 factory-docs 技能为准，此处不重复。

- 每新增一篇决策笔记，都先搜索同一决策的旧笔记，按完全替代或部分替代处理。
- 四种状态目录各有自己的规则：[proposed](${link(lang, 'proposed/AGENTS.md')})、[implemented](${link(lang, 'implemented/AGENTS.md')})、[rejected](${link(lang, 'rejected/AGENTS.md')})、[archived](${link(lang, 'archived/AGENTS.md')})。
- \`archived/\` 下的文件已冻结，不修改，也不作为当前依据。
- \`factory/\` 与 \`acceptance/\` 是证据，不是决策，不能直接当作规则或文档执行。
- 不记录密钥、原始模型对话、外部知识库正文、日志原文或本机私有路径。`,
  }

  const stateZh = {
    proposed: (lang) => `# proposed/ 规则

这里存放已提出、尚未实施的决策提案。

- 准入：方案、备选方案与验收条件齐备的提案才放进来，问题一节应能独立成立。
- 维护：提案决定未落地前，随讨论更新理由与验收条件；同一主题只保留一篇有效提案。
- 流转：实施完成后移到 [implemented](${linkDir(lang, 'implemented', 'AGENTS.md')})，并把方案改写为现在时的决策。
- 否决或放弃的提案移到 [rejected](${linkDir(lang, 'rejected', 'AGENTS.md')})，不要留在 proposed 里。
- 未实施的提案不归档。仅在无需保留理由且确认没有入链时，才可删除冗余提案。`,
    implemented: (lang) => `# implemented/ 规则

这里存放已实施、仍在指导后续工作的决策。

- 准入：只有真正落地的决策才能移入，并写明当前生效的结果。
- 维护：文件移动、改名或默认值变化时同步更新事实，保持现在时描述。
- 流转：只有在决策完全失效、独特依据已迁出且入链已修复时，才移到 [archived](${linkDir(lang, 'archived', 'AGENTS.md')})。
- 已否决或未实施的提案不能放在这里。
- 日期与主题名保持不变，移动目录时连同日期与主题一起迁移。`,
    rejected: (lang) => `# rejected/ 规则

这里存放被否决的提案，仅用于防止重犯相同的误用。

- 准入：只有能阻止某个看似合理的错误时才保留；否则删除。
- 维护：在状态行写一句否决理由，并保留被否决的方案与理由，不作为实施依据。
- 流转：被否决的提案不再继续修改；如前提变化，另起新提案，不复用旧文件。
- 被否决的提案不归档，也不进入 implemented。
- 日期取原提出日期，否决理由写清何时何种条件下放弃。`,
    archived: (lang) => `# archived/ 规则

这里存放已实施、且不再指导后续工作但仍有历史价值的决策。

- 准入：只有已实施的笔记才能归档；未实施的提案改为否决或删除。
- 维护：由操作者运行 \`factory docs archive\` 在状态行下记录日期，冻结后不再修改。
- 流转：只进不出；不作为当前依据，遇同类决策先查 \`archived/\` 再另写新笔记。
- 归档前修复全部活动入链。新笔记只链接当前有效的依据。
- 归档笔记的日期与主题名保持原样，跨语言译本随主文一起移动。`,
  }

  const en = {
    readme: (lang) => `# Process notes

This directory holds two kinds of content: decision notes that record why a decision was made, what was given up, and how it is verified; and temporary evidence that stores retrospective and acceptance results. Verified facts of lasting value eventually move into the project documentation directory \`docs/\`.

## Directory layout

\`\`\`text
.agents/notes/
  proposed/<category>/yyyy-mm-dd-topic.md     Proposed, pending implementation
  implemented/<category>/yyyy-mm-dd-topic.md  Implemented, updated with actual results
  rejected/<category>/yyyy-mm-dd-topic.md     Rejected, kept only to prevent misuse
  archived/<category>/yyyy-mm-dd-topic.md     Implemented, frozen, no longer guides work
  factory/                                    Retrospectives from factory retro --write
  acceptance/                                 Acceptance records and screenshots
\`\`\`

The six category directories under every state hold a \`.gitkeep\` placeholder so Git tracks the empty directories.

- States: \`proposed\`, \`implemented\`, \`rejected\`, \`archived\`. Admission and transitions are described in each state's rules: [proposed](${link(lang, 'proposed/AGENTS.md')}), [implemented](${link(lang, 'implemented/AGENTS.md')}), [rejected](${link(lang, 'rejected/AGENTS.md')}), [archived](${link(lang, 'archived/AGENTS.md')}).
- Categories: \`feature\` (new capability), \`bug-fix\` (defect fix), \`simplification\` (behavior-preserving simplification), \`architecture\` (delivered source structure), \`process\` (tools and workflow), \`testing\` (test strategy and facilities).
- File name: \`yyyy-mm-dd-topic.md\`, dated when the topic was first proposed.

## When to write a decision note

Write a note only when the rationale affects future work and code, tests, or current documentation cannot explain it. Skip mechanical changes and minor interface adjustments. Update an existing note for the same decision instead of adding another.

## Format

\`\`\`markdown
# Note: <title>

Status: proposed | implemented | rejected (one sentence explaining why)

## Problem
## Proposal (proposed) or Decision (implemented)
## Alternatives
## Acceptance criteria and risks (proposed) or Impact and verification (implemented)
\`\`\`

- Explain the problem independently of the proposal.
- Always record alternatives actually considered and why they were ruled out.
- Give reproducible commands, test names, or a pointer to the review findings. State the scope and remaining gaps.
- When the state changes, move the directory and update the status line and sections together; after implementation move it from \`proposed/\` to \`implemented/\`.
- Only implemented notes may be archived. When moving to \`archived/\`, add \`Archived: yyyy-mm-dd\` below the status line and never edit the note again.

## Replacement and checks

- Full replacement: keep the old note's unique rationale, alternatives, impact and verification gaps in the new note, fix inbound links, then delete or archive the old note.
- Partial replacement: keep both notes and link them; keep maintaining facts in the older note that still hold.
- Convergence: keep a single authoritative note per decision; merge, redirect, or archive duplicates and stale notes so two sources are never authoritative at once.

## Evidence directories

\`factory/\` and \`acceptance/\` are evidence, not decisions and not current rules. Retrospectives contain aggregate counts and fixed categories without raw log text. Evidence enters \`docs/\` only after meeting the project's promotion gate and receiving independent review and human confirmation. Review comments alone cannot authorize a merge.

## Privacy

Never record secrets, tokens, personal data, raw model conversations, external knowledge base text, raw logs, or private local paths in notes. Redact screenshots first.`,

    rootAgents: (lang) => `# .agents/notes/ rules

This directory holds process notes: decision notes and temporary evidence. See [README](${link(lang, 'README.md')}) for directory layout, format, and replacement rules; general writing guidance follows the factory-docs skill installed in the project and is not repeated here.

- Before adding a decision note, search for earlier notes about the same decision and apply the full or partial replacement rules.
- Each of the four state directories has its own rules: [proposed](${link(lang, 'proposed/AGENTS.md')}), [implemented](${link(lang, 'implemented/AGENTS.md')}), [rejected](${link(lang, 'rejected/AGENTS.md')}), [archived](${link(lang, 'archived/AGENTS.md')}).
- Files under \`archived/\` are frozen. Never edit them or treat them as current guidance.
- \`factory/\` and \`acceptance/\` are evidence, not decisions; never apply them directly as rules or documentation.
- Never record secrets, raw model conversations, external knowledge base text, raw logs, or private local paths.`,
  }

  const stateEn = {
    proposed: (lang) => `# proposed/ rules

Stores decision proposals that are raised but not yet implemented.

- Admission: only a proposal with a problem that stands alone, alternatives, and acceptance criteria may enter.
- Maintenance: update the rationale and acceptance criteria as the proposal evolves; keep one active proposal per topic.
- Transition: when implementation completes, move it to [implemented](${linkDir(lang, 'implemented', 'AGENTS.md')}) and rewrite the proposal as a decision in the present tense.
- Rejected or abandoned proposals move to [rejected](${linkDir(lang, 'rejected', 'AGENTS.md')}); do not leave them under proposed.
- Never archive an unimplemented proposal. Remove a redundant proposal only if no rationale or incoming links remain.`,
    implemented: (lang) => `# implemented/ rules

Stores implemented decisions that still guide future work.

- Admission: only a decision that actually shipped may enter, stating the current outcome.
- Maintenance: when files move, are renamed, or defaults change, update the facts and keep present-tense wording.
- Transition: only after the decision is fully retired, its rationale preserved and inbound links repaired, move it to [archived](${linkDir(lang, 'archived', 'AGENTS.md')}).
- Rejected or unimplemented proposals do not belong here.
- Keep the date and topic name unchanged; move the date and topic together when changing directories.`,
    rejected: (lang) => `# rejected/ rules

Stores rejected proposals, kept only to prevent a repeated mistake.

- Admission: keep only proposals that block a plausible misuse; delete the rest.
- Maintenance: write a one-sentence reason on the status line and keep the rejected proposal and rationale; it is not implementation guidance.
- Transition: rejected proposals are no longer edited; if premises change, raise a new proposal instead of reusing the old file.
- Rejected proposals are neither archived nor moved to implemented.
- Use the original proposal date and state when and why the proposal was rejected.`,
    archived: (lang) => `# archived/ rules

Stores implemented decisions that no longer guide work but retain historical value.

- Admission: only implemented notes may be archived; rejected or deleted unimplemented proposals never enter here.
- Maintenance: an operator runs \`factory docs archive\` to date the entry below the status line. Never edit a frozen record.
- Transition: entries only enter, never leave; they are not current guidance, so check \`archived/\` before writing a new note on the same topic.
- Repair all active inbound links before archiving. New notes link only to current sources.
- Keep the original date and topic name; move translated versions together with the primary note.`,
  }

  return { zh, en, stateZh, stateEn }
}

const encoding = text => text.endsWith('\n') ? text : text + '\n'

function fail(message) { throw new Error(message) }

function validatePolicy(policy) {
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy)) fail('policy 必须是对象')
  const { primary, languages } = policy
  if (typeof primary !== 'string' || !primary) fail('policy.primary 无效')
  if (!Array.isArray(languages) || !languages.length ||
      languages.some(tag => typeof tag !== 'string' || !tag) ||
      new Set(languages).size !== languages.length || !languages.includes(primary)) {
    fail('policy.languages 无效')
  }
  return { primary, languages: [...languages] }
}

// Check an existing path segment by segment without following symlinks.
function checkPath(root, parts) {
  let path = root
  for (const part of parts) {
    path = join(path, part)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) return
    if (info.isSymbolicLink()) fail('拒绝通过符号链接写入：' + parts.join('/'))
  }
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !info.isFile()) fail('路径不是普通文件：' + parts.join('/'))
}

function templateVersions(policy) {
  const { primary, languages } = policy
  if (!TEMPLATE_LANGUAGES.includes(primary)) return []
  // Primary first, then the other supported languages in policy order. Other
  // languages are listed in `unsupported` and get no fabricated translation.
  const ordered = [primary, ...languages.filter(tag => tag !== primary)]
  return [...new Set(ordered.filter(tag => TEMPLATE_LANGUAGES.includes(tag)))]
}

function suffixFor(tag, primary) {
  return tag === primary ? '.md' : '.' + tag + '.md'
}

export function initNotes(root, policy, { dryRun = false } = {}) {
  if (typeof root !== 'string' || !root) fail('root 必须是目录路径')
  if (typeof dryRun !== 'boolean') fail('dryRun 必须是布尔值')
  const { primary, languages } = validatePolicy(policy)
  const unsupported = languages.filter(tag => !TEMPLATE_LANGUAGES.includes(tag))
  const versions = templateVersions({ primary, languages })
  const templates = buildTemplates(primary)

  // --- Directories -------------------------------------------------------
  const noteParts = [...NOTES]
  const directories = [['.agents'], noteParts]
  for (const state of STATES) {
    directories.push([...noteParts, state])
    for (const category of CATEGORIES) directories.push([...noteParts, state, category])
  }

  // --- Files -------------------------------------------------------------
  const files = []
  for (const state of STATES) {
    for (const category of CATEGORIES) {
      files.push({ parts: [...noteParts, state, category, '.gitkeep'], text: '' })
    }
  }
  // Repo-level README.md and AGENTS.md with one translation per supported
  // language. A primary language without a template leaves the docs to the
  // project; only the directory layout is created.
  for (const tag of versions) {
    const suffix = suffixFor(tag, primary)
    const pack = tag === 'zh' ? templates.zh : templates.en
    files.push({ parts: [...noteParts, 'README' + suffix],
      text: encoding(pack.readme(tag)) })
    files.push({ parts: [...noteParts, 'AGENTS' + suffix],
      text: encoding(pack.rootAgents(tag)) })
  }
  for (const state of STATES) {
    for (const tag of versions) {
      const pack = tag === 'zh' ? templates.stateZh : templates.stateEn
      files.push({ parts: [...noteParts, state, 'AGENTS' + suffixFor(tag, primary)],
        text: encoding(pack[state](tag)) })
    }
  }

  // Validate every path before writing anything. Symlinks anywhere along the
  // path are rejected so nothing escapes the project tree.
  for (const parts of directories) {
    let path = root
    for (const part of parts) {
      path = join(path, part)
      const info = lstatSync(path, { throwIfNoEntry: false })
      if (!info) break
      if (info.isSymbolicLink()) fail('拒绝通过符号链接写入：' + parts.join('/'))
      if (!info.isDirectory()) fail('路径不是目录：' + parts.join('/'))
    }
  }
  for (const file of files) checkPath(root, file.parts)

  // Determine what is missing without writing.
  const created = []
  const skipped = []
  const missingDirs = directories.filter(parts => {
    const path = join(root, ...parts)
    const info = lstatSync(path, { throwIfNoEntry: false })
    return !info
  })
  for (const parts of missingDirs) created.push(parts.join('/'))
  for (const file of files) {
    const path = join(root, ...file.parts)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (info) skipped.push(file.parts.join('/'))
    else created.push(file.parts.join('/'))
  }
  if (dryRun) return { created, skipped, unsupported }

  // Create the missing directories in parent-first order.
  for (const parts of missingDirs) mkdirSync(join(root, ...parts))
  // Create the missing files with wx. Existing files are user content:
  // skipped, never edited or overwritten.
  for (const file of files) {
    if (skipped.includes(file.parts.join('/'))) continue
    writeFileSync(join(root, ...file.parts), file.text, { flag: 'wx', mode: 0o644 })
  }
  return { created, skipped, unsupported }
}
