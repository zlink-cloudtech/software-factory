import { withoutApprovalKeys } from '../approval.mjs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { ORCA_ROLES, botMap, orcaGroupName } from '../contract.mjs'
import { database, ensureGroup, sqlite } from './orca-groups.mjs'

const valid = value => typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\p{Cc}]/u.test(value)
const session = value => valid(value) && /^bot-group-member-[a-zA-Z0-9_-]+$/.test(value)

// The group ID comes from the local store. Encode as a hex literal rather
// than interpolating an opaque value into SQL. Tokens are validated below.
function snapshot(db, groupId, messages = 'NULL') {
  if (!valid(groupId)) throw Error('缺少 Orca 群 ID')
  const key = "CAST(X'" + Buffer.from(groupId).toString('hex') + "' AS TEXT)"
  const query = "SELECT json_object('room',json(g.record),'messages'," + messages +
    ') FROM bot_groups g WHERE g.id=' + key
  const result = spawnSync(sqlite, ['-readonly', '-batch', '-init', '/dev/null', resolve(db)], {
    env: withoutApprovalKeys(process.env),
    input:query, encoding:'utf8', timeout:3000, maxBuffer:4 * 1024 * 1024, stdio:['pipe','pipe','ignore']
  })
  if (result.status === 0) {
    try { return JSON.parse(result.stdout) } catch { /* never echo group or message data */ }
  }
  throw Error('无法只读核实 Orca 群组与派单，请检查群组是否存在及数据库版本。')
}

function verifyRoom(room, {groupId,groupName}) {
  const members = room?.members
  if (room?.id !== groupId || room.name !== groupName ||
      (room.remoteMembers !== undefined && (!Array.isArray(room.remoteMembers) || room.remoteMembers.length)) ||
      !Array.isArray(members) || members.length !== ORCA_ROLES.length ||
      !members.every(m => valid(m?.botId) && session(m.sessionId)) ||
      new Set(members.map(m => m.botId)).size !== members.length ||
      new Set(members.map(m => m.sessionId)).size !== members.length) {
    throw Error('Orca 群组、岗位 ID 或群成员会话缺失、冲突或已变更。')
  }
  return members
}

export function resolveSeat({team,bots,role}, db = database) {
  const names = botMap({}, undefined, team)
  if (!team || typeof role !== 'string' || !Object.hasOwn(names,role) || !Array.isArray(bots) || bots.length !== ORCA_ROLES.length ||
      new Set(bots.map(b => b?.role)).size !== bots.length ||
      !bots.every(b => typeof b?.role === 'string' && Object.hasOwn(names,b.role) && names[b.role] === b.name &&
        (b.status === undefined || b.status === 'ready'))) throw Error('Orca 团队机器人或指定岗位无效。')
  const group = ensureGroup({name:orcaGroupName(team), bots, dryRun:true}, {database:db})
  if (group.status !== 'ready') throw Error('尚未找到已绑定的 Orca 团队群聊，请核对 factory group --dry-run。')
  const seat = {groupId:group.id, groupName:group.name}
  const members = verifyRoom(snapshot(db,group.id).room,seat)
  if (!bots.every(bot => members.some(m => m.botId === bot.id))) throw Error('Orca 群组成员已变更。')
  const bot = bots.find(b => b.role === role)
  const {sessionId} = members.find(m => m.botId === bot.id)
  return { ...seat, botId:bot.id, botName:bot.name, sessionId }
}

// Orca updates turns[] in the original owner automation message. Never read
// a Home conversation, a later chat message, or a reply selected by time.
export function readTurn(seat, token, db = database, expectedPrompt) {
  if (typeof token !== 'string' || !/^SF_[0-9a-f]{32}$/.test(token)) throw Error('无效的 Orca 群派单令牌。')
  if (typeof expectedPrompt !== 'string' || !expectedPrompt.includes(token)) throw Error('缺少 Orca 群派单原文。')
  if (!valid(seat?.botId) || !valid(seat.botName) || !session(seat.sessionId) || !valid(seat.groupName)) {
    throw Error('无效的 Orca 群派单席位。')
  }
  const messages = "json((SELECT json_group_array(json_object('id',id,'record',json(record))) FROM (" +
    "SELECT id,record FROM bot_group_messages WHERE group_id=g.id AND json_extract(record,'$.author.kind')='owner' " +
    "AND json_type(record,'$.automationRun')='object' AND (' '||json_extract(record,'$.text')||' ') " +
    "GLOB '*[^a-zA-Z0-9_]" + token + "[^a-zA-Z0-9_]*' LIMIT 2)))"
  const data = snapshot(db,seat.groupId,messages)
  const members = verifyRoom(data.room,seat)
  if (!members.some(m => m.botId === seat.botId && m.sessionId === seat.sessionId)) {
    throw Error('Orca 派单岗位群会话已变更。')
  }
  if (!data.messages.length) return null
  if (data.messages.length !== 1) throw Error('Orca 群派单令牌重复，无法确认唯一回执。')
  const [{id,record}] = data.messages
  const {automation,runId,trigger,scheduledFor,instructionsLength} = record.automationRun
  const turns = record.turns
  if (!valid(id) || record.id !== id || record.groupId !== seat.groupId ||
      !valid(runId) || !valid(automation?.id) || automation.name !== 'Factory ' + token ||
      automation.bot?.botId !== seat.botId || !Array.isArray(turns) || turns.length !== 1) {
    throw Error('Orca 群派单或自动化身份不匹配。')
  }
  // A fast reply can arrive before the scheduler is polled. Verify the
  // one-shot run on the message itself, even when the automation is gone.
  const by = automation.once?.by
  if (trigger !== 'scheduled' || !Number.isSafeInteger(by) || by <= 0 ||
      by !== scheduledFor || !Number.isFinite(new Date(by).getTime())) {
    throw Error('Orca 群派单一次性排程不匹配。')
  }
  // Orca may append a scheduling notice. Do not strip arbitrary trailing
  // instructions, whitespace, or other text that merely looks like a notice.
  const suffix = new Date(by).toISOString() + ', the time you were asked to act at. This is the only run.]'
  const expected = [expectedPrompt, ...['it is ', 'this was due at '].map(prefix =>
    expectedPrompt + '\n\n[Orca: ' + prefix + suffix)]
  if ((instructionsLength !== undefined && instructionsLength !== expectedPrompt.length) ||
      !expected.includes(record.text)) {
    throw Error('Orca 群派单正文不匹配。')
  }
  const [turn] = turns
  if (!valid(turn?.operationId) || turn.botId !== seat.botId || turn.botName !== seat.botName ||
      turn.sessionId !== seat.sessionId) throw Error('Orca 群派单机器人或群会话不匹配。')
  const result = { messageId:id, operationId:turn.operationId, automationId:automation.id, runId }
  if (turn.outcome === undefined) return result
  if (turn.outcome !== 'success') {
    const reason = ['error','failed','cancelled','canceled','timeout','aborted'].includes(turn.outcome) ? turn.outcome : 'unknown'
    return { ...result, failure:'Orca 群派单未成功完成（' + reason + '）。' }
  }
  if (typeof turn.reply !== 'string' || !turn.reply.trim() ||
      (turn.handedOff !== undefined && (!Array.isArray(turn.handedOff) || turn.handedOff.length))) {
    return { ...result, failure:'Orca 群派单缺少独立、有效的最终回复。' }
  }
  return { ...result, text:turn.reply }
}

// Resolve the room-message UUID in Orca's wake envelope. Never consume a
// turn by timestamp, nor interpret a peer relay or automation as the owner.
export function ownerEvent(seat, id, db = database, now = Date.now()) {
  if (typeof id!=='string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw Error('缺少本次原生群消息 ID。')
  const key = "CAST(X'" + Buffer.from(id).toString('hex') + "' AS TEXT)"
  // A short confirmation must follow the exact preview turn. An intervening
  // native message (even one never processed by intake) breaks that link.
  const {room,messages} = snapshot(db,seat.groupId,
    "(SELECT json_object('current',json(m.record),'previous',json((SELECT p.record FROM bot_group_messages p " +
    "WHERE p.group_id=g.id AND p.rowid<m.rowid ORDER BY p.rowid DESC LIMIT 1))) " +
    "FROM bot_group_messages m WHERE m.group_id=g.id AND m.id=" + key + ")")
  const {current:m,previous} = messages ?? {}
  const members = verifyRoom(room,seat)
  const turn = m?.turns?.[0]
  const allowed = new Set(['id','groupId','author','text','followUps','createdAt','turns'])
  if (room.hostId!=='local' || !members.some(m=>m.botId===seat.botId && m.sessionId===seat.sessionId) ||
      id!==m?.id || m.groupId!==seat.groupId || Object.keys(m).some(k=>!allowed.has(k)) ||
      m.author?.kind!=='owner' || Object.keys(m.author).length!==1 ||
      !Array.isArray(m.turns) || m.turns.length!==1 || !valid(turn?.operationId) ||
      turn.botId!==seat.botId || turn.botName!==seat.botName || turn.sessionId!==seat.sessionId ||
      turn.handedOff?.length || turn.outcome!==undefined || typeof m.text!=='string' || !m.text.trim() ||
      !Number.isSafeInteger(m.createdAt) || now<m.createdAt || now-m.createdAt>10*60*1000) {
    throw Error('无法核实当前机主消息。请在原群主对话向本队 Coordinator 发送纯文字。')
  }
  const name = '@'+seat.botName
  const text = m.text.startsWith(name) && /^\s/.test(m.text.slice(name.length)) ? m.text.slice(name.length).trim() : m.text
  const prior=previous?.turns?.[0]
  const preview=previous?.turns?.length===1 && prior.botId===seat.botId && prior.sessionId===seat.sessionId &&
    prior.outcome==='success' && !prior.handedOff?.length && typeof prior.reply==='string' && prior.reply.trim()
  return {id,text,createdAt:m.createdAt,...(preview ? {previous:previous.id,previousReply:prior.reply} : {})}
}
