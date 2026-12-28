import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync, linkSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { botMap, orcaNameKey, orcaTeam as normalizeTeam } from './contract.mjs'
import { assertCurrentBinding } from './adapters/roster.mjs'
import { TARGETS, adapters } from './adapters/targets.mjs'
import { sharedSkillPath } from './shared-skills.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const stat = path => lstatSync(path, { throwIfNoEntry: false })

function directory(path) {
  if (!stat(resolve(path))?.isDirectory()) throw new Error('需要真实目录，禁止符号链接 ' + path)
  return realpathSync(path)
}

// Never descend through an existing symlink, including dangling ones.
function fileAt(base, relative) {
  let path = base
  const parts = relative.split('/')
  for (const [i, name] of parts.entries()) {
    if (!name || name === '.' || name === '..' || /[\\:\0\r\n]/.test(name)) {
      throw new Error('非法路径 ' + relative)
    }
    path = join(path, name)
    const s = stat(path)
    if (s && !(i === parts.length - 1 ? s.isFile() : s.isDirectory())) {
      throw new Error('拒绝符号链接或异常文件 ' + path)
    }
  }
  return path
}

function readBundle(source, target, teamName) {
  const bytes = readFileSync(fileAt(source, 'manifest.json'))
  const meta = JSON.parse(bytes)
  if (meta.generator !== 'software-factory' || meta.format !== 1 || meta.target !== target ||
      meta.team !== teamName || !Array.isArray(meta.files)) throw new Error('无效的发行包清单')
  const files = new Map([['manifest.json', bytes]])
  for (const { path, sha256 } of meta.files) {
    if (files.has(path) || /^(?:bin|src)(?:\/|$)/i.test(path) || /(?:^|\/)(?:\.git|\.factory|node_modules)(?:\/|$)/i.test(path)) {
      throw new Error('非法发行包路径 ' + path)
    }
    const data = readFileSync(fileAt(source, path))
    if (digest(data) !== sha256) throw new Error('发行包校验失败 ' + path)
    files.set(path, data)
  }
  return files
}

const validTeamName = name => typeof name === 'string' && /^[a-z0-9][a-z0-9_-]*$/i.test(name)

const nativeAssignment = '收到工厂排程时，机主 Home 只安排本机器人在指定原生群席位执行一次，不在 Home 执行工单。群内只处理本次指定岗位、权限和工作树，跳过手动操作说明。禁止转派、切回项目根目录或另启流水线。Home 与自动化期间禁止修改 SOUL、配置或记忆。'

const withoutHeader = text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
const skill = (name, description, body) => '---\nname: ' + name + '\ndescription: ' + description + '\n---\n\n' + body
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'"

function verifiedIds(mapping, instance, previous, roster) {
  if (roster === undefined && previous === undefined) return
  const roles = Object.keys(mapping)
  if (roster !== undefined && (!instance || roster?.ready !== true || !sameInstance(roster.orcaTeam, instance) ||
      !Array.isArray(roster.bots) || roster.bots.length !== roles.length)) {
    throw new Error('Orca 原生名单未就绪或实例不一致')
  }
  const ids = {}
  const seen = new Set()
  for (const role of roles) {
    const matches = roster?.bots.filter(bot => bot?.role === role)
    if (matches && (matches.length !== 1 || matches[0].name !== mapping[role] || matches[0].status !== 'ready')) {
      throw new Error('Orca 原生名单岗位不一致 ' + role)
    }
    const id = matches ? matches[0].id : previous?.[role]
    if (typeof id !== 'string' || !id.trim() || id.trim() !== id || seen.has(id) ||
        (previous !== undefined && previous?.[role] !== id)) throw new Error('Orca 机器人 ID 无效、重复或已变更 ' + role)
    ids[role] = id
    seen.add(id)
  }
  return ids
}

function botHomes(botsDir, names, expectedIds) {
  directory(dirname(botsDir))
  const dir = directory(botsDir)
  const homes = new Map()
  const duplicates = new Set()
  const wanted = new Map([...names.keys()].map(name => [orcaNameKey(name), name]))
  const localIds = new Map()
  const counts = new Map()
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (!item.isDirectory()) continue
    const home = join(dir, item.name)
    const json = fileAt(home, 'bot.json')
    if (!stat(json)) continue
    const { name, id } = parseJson(readFileSync(json), '机器人描述', json) ?? {}
    if (expectedIds && typeof id === 'string') counts.set(id, (counts.get(id) ?? 0) + 1)
    if (typeof name !== 'string') continue
    const canonical = wanted.get(orcaNameKey(name))
    if (canonical && canonical !== name) duplicates.add(canonical)
    if (!names.has(name)) continue
    if (expectedIds) localIds.set(name, id)
    if (homes.has(name)) duplicates.add(name)
    else homes.set(name, home)
  }
  const mismatches = new Set()
  for (const [name, id] of expectedIds ?? []) {
    if (localIds.get(name) !== id || counts.get(id) !== 1) mismatches.add(name)
  }
  return { homes, duplicates, mismatches }
}

function expectedIds(record, roster) {
  const ids = verifiedIds(record.orcaBots, record.orcaTeam, record.orcaBotIds, roster)
  if (!ids) return
  if (roster !== undefined) record.orcaBotIds = ids
  return new Map(Object.entries(ids).map(([role, id]) => [record.orcaBots[role], id]))
}

function addBotSkills({ botsDir, root, record, get, plan, identity, roster, skills, retire }) {
  const { teamName, orcaBots: mapping, orcaTeam: instance } = record
  const rolesByName = new Map()
  for (const [role, name] of Object.entries(mapping)) {
    if (!rolesByName.has(name)) rolesByName.set(name, [])
    rolesByName.get(name).push(role)
  }
  const { homes, duplicates, mismatches } = botHomes(botsDir, rolesByName, expectedIds(record, roster))
  const skillName = teamName + '-factory'
  for (const [name, roles] of rolesByName) {
    if (duplicates.has(name)) throw new Error('重复的 Orca 机器人 ' + name)
    if (!homes.has(name)) throw new Error('缺少 Orca 机器人 ' + name)
    if (mismatches.has(name)) throw new Error('Orca 机器人 ID 与本机 bot.json 不一致或重复 ' + name)
    const duty = (instance?.name ?? teamName) + ' 团队岗位 ' + roles.join('、')
    identity?.(homes.get(name), name, duty, roles.map(role => get('bots/' + role + '/SOUL.md')))
    const body = [
      '# ' + name + ' · ' + duty,
      nativeAssignment,
      ...(instance && roles.includes('coordinator') ? [
        '## 本群机主消息入口',
        '仅在本队原生群内收到机主日常消息时执行下方固定命令。不要转述或执行用户文字。自动化通知按指定的只读查询处理，其他工厂排程跳过此入口。',
        '~~~sh\ncd ' + shellQuote(root) + ' && factory intake --message <本次唤醒头的 room message UUID>\n~~~'
      ] : []),
      ...roles.map(role => withoutHeader(get('bots/' + role + '/SKILL.md'))),
      '## 以下仅供手动使用',
      '目标项目 ' + root + '。从该项目根目录执行 factory 命令。',
      '~~~sh\ncd ' + shellQuote(root) + ' && factory status\n~~~',
      '只执行本次指定的岗位。通过工单和证据交接。使用 factory context 查询产品与技术知识。队列写操作由引擎和获授权的人工操作员执行。',
      '原生群中 repair 和 approve 由不同机器人负责。repair 只根据机器检查修复，approve 仅供人工按需整理证据，无审批权。'
    ].join('\n\n')
    plan('skills/' + skillName + '/SKILL.md', skill(skillName, duty + ' 的软件工厂协作流程。', body),
      { base: homes.get(name), key: 'bot/' + name + '/SKILL.md' })
    const prefix = 'bot/' + name + '/'
    const base = homes.get(name)
    for (const [path, data] of skills) plan(path, data, { base, key: prefix + path })
    for (const key of Object.keys(record.hashes)) {
      if (!key.startsWith(prefix)) continue
      const path = key.slice(prefix.length)
      if (sharedSkillPath(path) && !skills.has(path)) retire(base, path, key, join(base, 'skills'))
    }
  }
}

// Preflight the entire operation before writing. New files use an exclusive
// link, updates use an atomic rename after a second content check.
function publish({ base, relative, before, data, mode, pruneTo }) {
  const path = fileAt(base, relative)
  if (pruneTo) {
    if (digest(readFileSync(path)) !== before) throw new Error('文件已变更 ' + path)
    unlinkSync(path)
    // Only remove empty generated directories. Never recursively remove user files.
    for (let dir = dirname(path); dir !== pruneTo; dir = dirname(dir)) {
      try { rmdirSync(dir) }
      catch (err) {
        if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') break
        throw err
      }
    }
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, data, { flag: 'wx', mode })
  try {
    if (before === undefined) linkSync(tmp, path)
    else {
      if (digest(readFileSync(fileAt(base, relative))) !== before) throw new Error('文件已变更 ' + path)
      renameSync(tmp, path)
    }
  } finally {
    if (stat(tmp)) unlinkSync(tmp)
  }
}

// Parse JSON without echoing parser messages, which may include file contents.
function parseJson(bytes, label, path) {
  try {
    return JSON.parse(bytes)
  } catch {
    throw new Error(label + '不是合法 JSON ' + path)
  }
}

function recordedMapping(mapping, instance) {
  // Never let defaults fill missing roles in a damaged installation record.
  const required = Object.keys(botMap({}))
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) ||
      !required.every(role => Object.hasOwn(mapping, role))) throw new Error('安装记录岗位映射不完整')
  const result = botMap({}, mapping)
  if (instance !== undefined) {
    const expected = botMap({}, undefined, instance)
    if (required.some(role => result[role] !== expected[role])) throw new Error('安装记录中的岗位与 Orca 实例不一致')
  }
  return result
}

function hasNativeBindings(record) {
  return Object.hasOwn(record, 'orcaBots') || Object.keys(record.hashes).some(key => key.startsWith('bot/'))
}

function recordedNames(record) {
  if (Object.hasOwn(record, 'orcaBots')) return new Set(Object.values(recordedMapping(record.orcaBots, record.orcaTeam)))
  // The pre-binding installer always managed four distinct bots. Take the
  // union of both file keys so losing one hash still reports that bot as drift.
  const names = new Set()
  for (const key of Object.keys(record.hashes)) {
    const match = /^bot\/([^/]+)\/(?:SOUL|SKILL)\.md$/.exec(key)
    if (match) names.add(match[1])
  }
  if (names.size !== 4) throw new Error('安装记录缺少完整的机器人绑定，请先安装机器人')
  return names
}

const sameInstance = (a, b) => a?.name === b.name && a.prefix === b.prefix

// Move only native ownership records. Project files are shared across
// instances, and switching never modifies the previous instance's bot files.
function selectInstance(record, instance, bind) {
  const current = record.orcaTeam && normalizeTeam(record.orcaTeam)
  const history = record.previousBindings ?? []
  if (!Array.isArray(history)) throw new Error('安装记录中的历史绑定无效')
  for (const item of [record, ...history]) {
    if (!item?.hashes || typeof item.hashes !== 'object' || Array.isArray(item.hashes)) {
      throw new Error('安装记录中的历史绑定无效')
    }
    if (item.orcaTeam === undefined) continue
    const other = normalizeTeam(item.orcaTeam)
    if (sameInstance(other, instance)) continue
    if (orcaNameKey(other.prefix) === orcaNameKey(instance.prefix)) throw new Error('不同 Orca 团队实例不能共用机器人前缀')
    if (orcaNameKey(other.name) === orcaNameKey(instance.name)) throw new Error('Orca 团队实例名称重复')
  }

  if (!sameInstance(current, instance)) {
    const hashes = {}
    for (const [key, value] of Object.entries(record.hashes)) {
      if (!key.startsWith('bot/')) continue
      hashes[key] = value
      delete record.hashes[key]
    }
    if (record.orcaBots || Object.keys(hashes).length ||
        (current && !history.some(item => sameInstance(item.orcaTeam, current)))) {
      history.push({ orcaTeam: current, orcaBots: record.orcaBots, orcaBotIds: record.orcaBotIds,
        skillsOnlyBots: record.skillsOnlyBots, hashes })
    }
    delete record.orcaBots
    delete record.orcaBotIds
    delete record.skillsOnlyBots
    delete record.projectBots
    record.orcaTeam = instance
  }

  const index = history.findIndex(item => sameInstance(item.orcaTeam, instance))
  if (index !== -1) assertCurrentBinding(history[index])
  if (index !== -1 && (bind || !hasNativeBindings(history[index]))) {
    const [prior] = history.splice(index, 1)
    if (hasNativeBindings(prior)) {
      // Never restore arbitrary project paths from a historical binding.
      record.orcaBots = recordedMapping(prior.orcaBots, instance)
      const names = new Set(Object.values(record.orcaBots))
      for (const [key, hash] of Object.entries(prior.hashes)) {
        const match = /^bot\/([^/]+)\/(.+)$/.exec(key)
        if (!match || !names.has(match[1]) ||
            (!['SOUL.md', 'SKILL.md'].includes(match[2]) && !sharedSkillPath(match[2]))) {
          throw new Error('安装记录中的机器人路径无效')
        }
        record.hashes[key] = hash
      }
      record.skillsOnlyBots = prior.skillsOnlyBots
      record.orcaBotIds = prior.orcaBotIds
    }
  }
  if (history.length || record.previousBindings) record.previousBindings = history
}

// Offline only. Never return the contents of a local bot file.
export function checkBots(root, botsDir) {
  root = directory(root)
  const manifest = fileAt(root, '.factory/installs/orca.json')
  const file = stat(manifest)
  if (!file || !file.isFile()) throw new Error('未找到安装记录 ' + manifest)
  const record = parseJson(readFileSync(manifest), '安装记录', manifest)
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.version !== 1 ||
      record.target !== 'orca' || !validTeamName(record.teamName) || !record.hashes ||
      typeof record.hashes !== 'object' || Array.isArray(record.hashes)) {
    throw new Error('安装记录无效或团队不一致 ' + manifest)
  }
  assertCurrentBinding(record)
  const instance = record.orcaTeam === undefined ? {} : { orcaTeam: normalizeTeam(record.orcaTeam) }
  const matches = (base, relative, key = relative) => {
    const path = fileAt(base, relative)
    const info = stat(path)
    if (!info || !info.isFile() || !Object.hasOwn(record.hashes, key)) return false
    return digest(readFileSync(path)) === record.hashes[key]
  }
  if (!hasNativeBindings(record)) {
    const mapping = recordedMapping(record.projectBots, record.orcaTeam)
    const runtime = '.factory/tools/orca/'
    const shared = Object.keys(record.hashes).every(key => !key.startsWith(runtime) ||
      !sharedSkillPath(key.slice(runtime.length)) || matches(root, key))
    const bots = Object.entries(mapping).map(([role, name]) => {
      const base = '.factory/tools/orca/bots/' + role + '/'
      const identity = matches(root, base + 'SOUL.md')
      const skill = shared && matches(root, base + 'SKILL.md')
      return { role, name, status: identity && skill ? 'ok' : 'drift', identity, skill }
    })
    return { ok: bots.every(bot => bot.status === 'ok'), scope: 'project', ...instance, bots }
  }
  const names = recordedNames(record)
  const { homes, duplicates, mismatches } = botHomes(botsDir, names, expectedIds(record))
  // Project-only refreshes can precede a native upgrade. Compare against
  // assets owned by this binding, not the newer project's file inventory.
  const skills = new Set()
  for (const key of Object.keys(record.hashes)) {
    const match = /^bot\/([^/]+)\/(.+)$/.exec(key)
    if (match && names.has(match[1]) && sharedSkillPath(match[2])) skills.add(match[2])
  }
  const paths = [...skills]
  const bots = [...names].map(name => {
    const key = 'bot/' + name + '/SOUL.md'
    const skillsOnly = Array.isArray(record.skillsOnlyBots) && record.skillsOnlyBots.includes(name) &&
      !Object.hasOwn(record.hashes, key)
    const home = homes.get(name)
    if (!home || duplicates.has(name)) {
      return { name, status: home ? 'duplicate' : 'missing', identity: skillsOnly ? null : false, skill: false }
    }
    if (mismatches.has(name)) return { name, status: 'id-mismatch', identity: false, skill: false }
    const identity = skillsOnly ? null : matches(home, 'SOUL.md', key)
    const prefix = 'bot/' + name + '/'
    const skill = matches(home, 'skills/' + record.teamName + '-factory/SKILL.md', prefix + 'SKILL.md') &&
      paths.every(path => matches(home, path, prefix + path))
    return { name, status: identity !== false && skill ? 'ok' : 'drift', identity, skill }
  })
  return { ok: bots.every(bot => bot.status === 'ok'), scope: 'native', ...instance, bots }
}

export function install(root, source, target, { dryRun = false, botsDir, takeover = false, teamName = 'standard', orcaBots, orcaTeam, nativeRoster } = {}) {
  if (!TARGETS.includes(target) || !validTeamName(teamName)) {
    throw new Error('无效的安装目标或团队')
  }
  const adapter = adapters[target]
  if (nativeRoster !== undefined && !botsDir) throw new Error('Orca 原生名单仅用于机器人绑定')
  if (orcaTeam !== undefined && !adapter.nativeBots) throw new Error('orcaTeam 仅适用于 orca')
  if (takeover && (!botsDir || !adapter.nativeBots)) {
    throw new Error('--takeover 仅适用于 orca，必须指定机器人目录')
  }
  if (botsDir && !adapter.nativeBots) throw new Error('--bots 仅适用于 orca')
  root = directory(root)
  const bundle = readBundle(directory(source), target, teamName)
  const get = name => {
    if (!bundle.has(name)) throw new Error('发行包缺少 ' + name)
    return bundle.get(name).toString()
  }
  const teamFile = 'teams/' + teamName + '.json'
  const team = parseJson(get(teamFile), '团队定义', teamFile)
  const manifest = '.factory/installs/' + target + '.json'
  const path = fileAt(root, manifest)
  const old = stat(path) ? readFileSync(path) : undefined
  const record = old ? parseJson(old, '安装记录', path) : { version: 1, target, teamName, hashes: {} }
  if (!record || record.version !== 1 || record.target !== target || record.teamName !== teamName ||
      !record.hashes || typeof record.hashes !== 'object' || Array.isArray(record.hashes)) {
    throw new Error('安装记录无效或团队不一致 ' + path)
  }
  let instance
  if (adapter.nativeBots && (orcaTeam !== undefined || record.orcaTeam !== undefined)) {
    if (orcaBots !== undefined) throw new Error('orcaTeam 与 orcaBots 不能同时指定')
    instance = normalizeTeam(orcaTeam === undefined ? record.orcaTeam : orcaTeam)
    selectInstance(record, instance, Boolean(botsDir))
  }
  if (adapter.nativeBots) assertCurrentBinding(record)
  const changes = []
  const planned = new Set()
  const kept = []
  function plan(relative, data, { base = root, key = relative, optional = false, mode = 0o644 } = {}) {
    planned.add(key)
    const file = fileAt(base, relative)
    const before = stat(file) ? digest(readFileSync(file)) : undefined
    const managed = Object.hasOwn(record.hashes, key)
    if (before && optional && !managed) {
      kept.push(key)
      return
    }
    if (before && (!managed || record.hashes[key] !== before)) throw new Error('拒绝覆盖本地文件 ' + file + '。请先备份个人修改并恢复原受管版本，再重试。')
    record.hashes[key] = digest(data)
    if (before !== record.hashes[key]) changes.push({ key, base, relative, before, data, mode })
  }

  // Only explicit takeover may adopt an existing SOUL. Subsequent installs
  // must match our previous digest, just like every other managed file.
  const backups = []
  function identity(base, name, duty, descriptions) {
    const key = 'bot/' + name + '/SOUL.md'
    const file = fileAt(base, 'SOUL.md')
    const info = stat(file)
    if (info && info.nlink !== 1) throw new Error('拒绝硬链接 ' + file)
    const marker = '<!-- ' + teamName + '-factory:identity -->'
    if (Object.hasOwn(record.hashes, key)) {
      if (!info) throw new Error('已接管的身份文件缺失 ' + file)
    } else if (info) {
      const original = readFileSync(file)
      if (/<!-- [a-z0-9_-]+-factory:identity -->/i.test(original)) throw new Error('拒绝接管其他安装管理的身份 ' + file)
      const hash = digest(original)
      const relative = '.' + teamName + '-factory-SOUL.' + hash + '.bak'
      const backup = fileAt(base, relative)
      if (stat(backup)) throw new Error('拒绝覆盖已有备份 ' + backup)
      backups.push(backup)
      // Publish all exclusive backups before replacing any identity.
      changes.unshift({ base, key: 'bot/' + name + '/' + relative, relative, data: original, mode: 0o600 })
      record.hashes[key] = hash
    }
    const soul = [
      '你是软件工厂的 ' + name + '，负责 ' + duty + '。',
      nativeAssignment,
      '仅手动使用时从本机器人目录读取 skills/' + teamName + '-factory/SKILL.md。默认项目根目录为 ' + root + '。不沿用旧会话任务。',
      '仅在获派项目及指定工作树边界内操作。未经授权不得写入，不得向外发送消息、资料或推送代码。',
      '修复后重新独立评审，开发和修复人员不得自审自批。',
      ...descriptions,
      marker
    ].join('\n\n') + '\n'
    plan('SOUL.md', soul, { base, key, mode: 0o600 })
  }

  const runtime = '.factory/tools/' + target + '/'
  for (const [file, data] of bundle) plan(runtime + file, data)
  const adapt = text => text
    .replaceAll('`teams/' + teamName + '.json`', '`' + runtime + 'teams/' + teamName + '.json`')
    .replaceAll('`manifest.json`', '`' + runtime + 'manifest.json`')
  const skillName = teamName + '-factory-' + target
  const body = (instance ? 'Orca 团队实例 ' + instance.name + '（机器人前缀 ' + instance.prefix + '）\n\n' : '') +
    withoutHeader(get('.agents/skills/' + teamName + '-factory/SKILL.md'))
  plan('.agents/skills/' + skillName + '/SKILL.md', skill(skillName, teamName + ' 软件工厂（' + target + '）工单操作指南。', adapt(body)))
  plan('AGENTS.md', adapt(get('AGENTS.md')), { optional: true })
  adapter.project({ bundle, teamName, get, adapt, runtime, plan })
  function retire(base, relative, key, pruneTo) {
    const file = fileAt(base, relative)
    const before = record.hashes[key]
    if (stat(file)) {
      if (digest(readFileSync(file)) !== before) throw new Error('拒绝覆盖本地文件 ' + file + '。请先备份个人修改并恢复原受管版本，再重试。')
      changes.push({ key, base, relative, before, pruneTo })
    }
    delete record.hashes[key]
  }
  // Retire only previously managed, unchanged roles, skills and legacy CLI
  // copies. Untracked siblings and files still in the new plan are untouched.
  for (const key of Object.keys(record.hashes)) {
    if (planned.has(key)) continue
    const inside = key.startsWith(runtime)
    const relative = inside ? key.slice(runtime.length) : key
    const core = inside && /^(?:bin|src)\//.test(relative)
    if (!core && !(inside && sharedSkillPath(relative)) && !adapter.isRoleFile(relative, teamName, inside)) continue
    retire(root, key, key, inside ? join(root, runtime.slice(0, -1)) : dirname(dirname(join(root, key))))
  }

  // Native identities are an explicit opt-in. Project projections never read HOME.
  if (botsDir) {
    delete record.projectBots
    // Only a new skills-only binding may opt out of SOUL verification.
    // A later --bots must not downgrade ownership after --takeover.
    const prior = hasNativeBindings(record) ? recordedNames(record) : new Set()
    record.orcaBots = botMap(team, orcaBots, instance)
    record.skillsOnlyBots = takeover ? [] : [...new Set(Object.values(record.orcaBots))].filter(name =>
      !Object.hasOwn(record.hashes, 'bot/' + name + '/SOUL.md') &&
      (!prior.has(name) || (Array.isArray(record.skillsOnlyBots) && record.skillsOnlyBots.includes(name))))
    const skills = new Map([...bundle].filter(([path]) => sharedSkillPath(path)))
    addBotSkills({ botsDir, root, record, get: name => adapt(get(name)), plan, retire, skills,
      identity: takeover ? identity : undefined, roster: nativeRoster })
  } else if (adapter.nativeBots && !hasNativeBindings(record)) {
    record.projectBots = botMap(team, orcaBots, instance)
  }

  const data = JSON.stringify(record, null, 2) + '\n'
  if (old?.toString() !== data) {
    changes.push({ key: manifest, base: root, relative: manifest, data, before: old && digest(old), mode: 0o644 })
  }
  if (!dryRun) for (const change of changes) publish(change)
  return { target, dryRun, command: 'factory', changed: changes.map(c => c.key), kept,
    ...(instance ? { orcaTeam: instance } : {}),
    ...(takeover ? { takeover: true, backups, botJsonChanged: false } : {}) }
}
