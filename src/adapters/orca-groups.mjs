import { withoutApprovalKeys } from '../approval.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { orcaNameKey, ORCA_ROLES } from '../contract.mjs'

export const database = join(homedir(), 'Library/Application Support/Orca/orchestration.db')
const uiLock = join(tmpdir(), 'factory-orca-group-' + (process.getuid?.() ?? 'desktop'))
export const sqlite = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'

// No message, session or folder data. Never interpolate project input into SQL.
// JSON aggregation returns [] for an empty table. Empty output is a read error.
const query = `
SELECT json_group_array(json_object(
  'id', g.id, 'name', json_extract(g.record, '$.name'),
  'recordId', json_extract(g.record, '$.id'),
  'host', json_extract(g.record, '$.hostId'),
  'revision', json_extract(g.record, '$.revision'),
  'mode', json_extract(g.record, '$.replyMode.kind'),
  'bot', json_extract(g.record, '$.replyMode.botId'),
  'members', json((SELECT json_group_array(json_extract(m.value, '$.botId'))
                   FROM json_each(g.record, '$.members') m)),
  'local', json_type(g.record, '$.members'),
  'remote', CASE json_type(g.record, '$.remoteMembers')
              WHEN 'array' THEN json_array_length(g.record, '$.remoteMembers')
              ELSE CASE WHEN json_type(g.record, '$.remoteMembers') IS NULL THEN 0 ELSE -1 END END
)) FROM bot_groups g;`

const valid = text => typeof text === 'string' && text.trim() && text.trim() === text

function existing(db, name, ids, bots, status = 'ready') {
  const result = spawnSync(sqlite, ['-readonly', '-batch', '-init', '/dev/null', db, query], {
    env: withoutApprovalKeys(process.env),
    stdio:['ignore', 'pipe', 'ignore'], encoding:'utf8', timeout:3000, maxBuffer:4 * 1024 * 1024
  })
  let rows
  if (result.status === 0) {
    try { rows = JSON.parse(result.stdout) } catch { /* fail closed */ }
  }
  if (!Array.isArray(rows) || rows.some(g => !valid(g?.id) || !valid(g.name))) {
    throw Error('无法只读核实 Orca 群组，请检查本机 Orca 数据库和 sqlite3 版本。')
  }
  const named = label => rows.filter(group => orcaNameKey(group.name) === orcaNameKey(label))
  const matchesRoster = group => group.local === 'array' && group.remote === 0 &&
    Array.isArray(group.members) && group.members.length === ids.size &&
    new Set(group.members).size === ids.size && group.members.every(id => ids.has(id))
  const matches = named(name)
  function report(group) {
    const result = { name:group.name, status, id:group.id }
    if (group.name !== name) result.expectedName = name
    if (!bots) return result
    const target = bots.find(b => b.role === 'coordinator')
    const current = group.mode === 'bot' ? bots.find(b => b.id === group.bot)?.role :
      ['all','mentions'].includes(group.mode) ? group.mode : undefined
    const known = current && group.recordId === group.id && group.host === 'local'
    const reply = result.reply = {
      expected:'coordinator', expectedName:target.name, current:known ? current : 'unknown',
      status:!known ? 'unknown' : current === 'coordinator' ? 'ready' : 'mismatch'
    }
    if (reply.status === 'ready') return result
    // A menu identifies members by display name only. Never use it when
    // another local group has the same roster, even under a different name.
    const hasAll = g => Array.isArray(g.members) && bots.every(b => g.members.includes(b.id))
    if (known && Number.isSafeInteger(group.revision) && group.revision > 0 &&
        rows.filter(hasAll).length === 1) {
      reply.instruction = '请先在 Orca 前台打开目标群，确认输入框为空，核实成员与当前回复人后再执行校准命令。'
      reply.confirmation = createHash('sha256').update(JSON.stringify([
        name, group.id, group.name, group.revision, group.mode, group.bot,
        bots.map(b => [b.role,b.id,b.name])
      ])).digest('hex').slice(0,24)
    }
    reply.next = reply.confirmation ? 'factory group --confirm ' + reply.confirmation :
      '请打开对应群，使用「回复」菜单选择本队 Coordinator，再运行 factory group --dry-run'
    return result
  }
  if (matches.length) {
    const [group] = matches
    if (matches.length !== 1 || group.name !== name) throw Error('Orca 群名冲突，已停止创建，请使用其他团队名。')
    if (!matchesRoster(group)) {
      throw Error('Orca 同名群成员与绑定的岗位 ID 不一致，已保留原群，请核对团队名和机器人前缀。')
    }
    return report(group)
  }
  // An owner may have created or renamed the group outside the factory.
  // Reuse only an unambiguous local group. Never rename it or change its roster.
  const alternatives = rows.filter(matchesRoster)
  if (!alternatives.length) return
  if (alternatives.length > 1) throw Error('多个 Orca 群组与绑定的岗位 ID 一致，已停止创建，请核对原生群聊。')
  const [group] = alternatives
  if (named(group.name).length !== 1) throw Error('Orca 群名冲突，无法唯一确认团队群组，已停止创建。')
  return report(group)
}

export function ensureGroup({ name, bots, create, setCoordinator, confirm, dryRun = false }, {
  database: db = database, lockPath = uiLock, attempts = 25, intervalMs = 250
} = {}) {
  const ids = new Set(bots.map(bot => bot.id))
  const roles = new Set(bots.map(bot => bot.role))
  if (!valid(name) || ids.size !== ORCA_ROLES.length || ids.size !== bots.length ||
      !ORCA_ROLES.every(role => roles.has(role)) || !bots.every(bot => valid(bot.id))) {
    throw Error('Orca 群名无效或缺少各岗位独立的机器人 ID。')
  }
  const read = status => existing(db, name, ids, setCoordinator && bots, status)
  const preview = read()
  if (confirm !== undefined && (dryRun || !confirm || preview?.reply?.confirmation !== confirm)) {
    throw Error('群组校准预览已失效，请先运行 factory group --dry-run 并核对群与默认回复人。')
  }
  if (preview && confirm === undefined) return preview
  if (dryRun) return { name, status:'missing' }
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) {
    throw Error('工厂工作进程无权创建或校准原生群。')
  }

  function poll(probe) {
    const sleeper = new Int32Array(new SharedArrayBuffer(4))
    for (let i = 0; i < attempts; i++) {
      if (i) Atomics.wait(sleeper, 0, 0, intervalMs)
      const result = probe()
      if (result) return result
    }
  }

  function calibrate(group, token) {
    const verify = () => {
      if (!token || read()?.reply?.confirmation !== token) {
        throw Error('群身份、版本或默认回复人已变更，或无法唯一核实。')
      }
    }
    try {
      verify()
      setCoordinator({name:group.name, bots, current:group.reply.current, beforeSubmit:verify})
      const result = poll(() => {
        const live = read(group.status)
        if (live?.id !== group.id || live.name !== group.name) throw Error('群身份已变更。')
        if (live.reply.status === 'ready') return live
      })
      if (result) return result
      throw Error('未回读到本队 Coordinator。')
    } catch (error) {
      throw Object.assign(Error('默认回复人设置未确认。' + error.message +
        ' 请核对目标群，在「回复」菜单选择本队 Coordinator，或重新预览校准。'),
      {code:error.code, next:'factory group --dry-run'})
    }
  }

  // All projects use one desktop. A concurrent installation must not click in
  // another project's dialog. Re-read after locking in case a peer finished.
  return withDesktop(() => {
    if (confirm !== undefined) return calibrate(preview, confirm)
    const group = read()
    if (group) return group
    if (typeof create !== 'function') throw Error('未提供 Orca 原生群组创建驱动。')
    create({ name, bots })
    const created = poll(() => read('created'))
    if (!created || created.name !== name) {
      throw Error('尚未确认 Orca 群组和全部岗位成员，已停止。请先检查原生群聊，勿重复提交。')
    }
    if (!setCoordinator || created.reply.status === 'ready') return created
    return calibrate(created, created.reply.confirmation)
  }, lockPath)
}

export function withDesktop(action, lockPath = uiLock) {
  try { mkdirSync(lockPath, {mode:0o700}) }
  catch { throw Error('无法独占 Orca 建群窗口，请检查其他安装任务和锁目录 ' + lockPath) }
  try { return action() } finally { rmdirSync(lockPath) }
}
