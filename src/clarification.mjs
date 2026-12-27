import { randomUUID } from 'node:crypto'
import { openDecisions, quotedField } from './spec-schema.mjs'

const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
const short = v => typeof v === 'string' && v.trim() && v.length <= 1600 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)
const questionKey = text => text.normalize('NFKC').trim().replace(/\s+/gu,' ').replace(/\s*\?$/u,'')

export class SpecBlocked extends Error {}

export function decode(text) {
  try {
    const data = JSON.parse(text)
    if (object(data)) return data
  } catch { /* Prose, Markdown and verdicts are not specifications. */ }
}

function ask(plan, questions, fields, round) {
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 5)
    throw new SpecBlocked('每轮澄清须提出 1 至 5 个问题')
  const seen = new Set(plan.answers.map(a => questionKey(a.question)))
  // Validate the entire batch before exposing even the first question.
  const batch = questions.map(entry => {
    const {question, options = [], field = fields.values().next().value} = entry ?? {}
    if (!object(entry) || Object.keys(entry).some(k => !['question','options','field'].includes(k)) ||
        !short(question) || (question.match(/[?？]/gu) ?? []).length > 1 ||
        !Array.isArray(options) || options.length > 5 || options.length === 1 ||
        !options.every(short) || new Set(options.map(s => s.trim())).size !== options.length)
      throw new SpecBlocked('每题须为单个问题，备选项须为不同的短文本')
    const key = questionKey(question)
    if (seen.has(key)) throw new SpecBlocked('重复询问本轮或已回答的问题')
    seen.add(key)
    if (field !== undefined && !fields.delete(field)) throw new SpecBlocked('未决字段无效或重复')
    const item = {questionId:randomUUID(), round, question:question.trim(), options}
    if (field !== undefined) item.field = field
    return item
  })
  plan.pending = batch.shift()
  plan.remaining = batch
}

export function answer(plan, questionId, value) {
  if (!plan?.pending || plan.pending.questionId !== questionId) throw Error('问题已变更，请重新核对当前问题')
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || value.includes('\0'))
    throw Error('请提供不超过 4096 字符的非空答案')
  plan.answers.push({...plan.pending, answer:value.trim()})
  if (plan.remaining?.length) plan.pending = plan.remaining.shift()
  else {
    delete plan.pending
    delete plan.remaining
  }
}

// One scan per call. A saved batch needs only operator answers until exhausted.
export async function clarify(plan, call, checkpoint) {
  if (plan.pending || plan.spec) return
  const source = decode(plan.unresolved ?? plan.draft)
  if (!source) throw new SpecBlocked('保存的规格草案无效')
  // Technical tasks from pre-split drafts are superseded by the tech phase.
  if (source) delete source.tasks
  const answered = new Set(plan.answers.slice(plan.since ?? 0).map(a => a.field))
  const fields = new Set(openDecisions(source).filter(path => !answered.has(path)))
  const feedback = fields.size ? '优先询问未决字段，field 从以下列表选取，省略则按顺序绑定：' + JSON.stringify([...fields]) : ''
  // Legacy plans had one question per round and no round counter.
  const round = plan.round === undefined ? plan.answers.length : plan.round + 1
  const reply = decode(await call('clarify',feedback,round))
  if (reply && Object.hasOwn(reply,'question')) ask(plan,[reply],fields,round)
  else if (reply && Object.keys(reply).length === 1 && Object.hasOwn(reply,'questions'))
    ask(plan,reply.questions,fields,round)
  else {
    if (fields.size) throw new SpecBlocked('必须先澄清未决字段 ' + fields.values().next().value)
    if (!object(reply?.spec) || Object.keys(reply).length !== 1)
      throw new SpecBlocked('澄清必须返回问题或完整规格，不能用结论代替')
    for (const {field} of plan.answers) {
      if (!field || field.startsWith('tasks[')) continue
      const value = quotedField(reply.spec,field)
      const prior = quotedField(source,field)
      if (answered.has(field)) {
        if (!value?.trim() || value === prior) throw new SpecBlocked('未回填已答字段 ' + field)
      } else if (value !== prior) throw new SpecBlocked('澄清不得改动已答字段 ' + field)
    }
    delete plan.unresolved
    delete plan.since
    plan.spec = JSON.stringify(reply.spec)
  }
  plan.round = round
  if (plan.spec) checkpoint('clarified')
}
