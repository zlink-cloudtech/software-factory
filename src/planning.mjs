// Spec generation happens once. Subsequent turns work from the saved draft,
// never from a rephrasing of the ticket or an invented operator response.
import { createHash, randomUUID } from 'node:crypto'
import { openDecisions, quotedField, validateSpec, validateReview } from './spec-schema.mjs'

const hash = text => createHash('sha256').update(text).digest('hex')
const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
const short = v => typeof v === 'string' && v.trim() && v.length <= 1600 && !/\p{Cc}/u.test(v)
const limit = 5
export class SpecBlocked extends Error {}

function decode(text) {
  try {
    const data = JSON.parse(text)
    if (object(data)) return data
  } catch { /* Do not treat prose, Markdown or a verdict as a specification. */ }
}

function ask(reply, plan) {
  const {question,options = []} = reply
  if (Object.keys(reply).some(k => !['question','options'].includes(k)) ||
      !short(question) || (question.match(/[?？]/gu) ?? []).length > 1 || /\p{Cf}/u.test(question) || !Array.isArray(options) || options.length > 5 || options.length === 1 ||
      !options.every(short) || new Set(options.map(s => s.trim())).size !== options.length)
    throw new SpecBlocked('澄清每轮只能返回一个问题，备选项须为不同的短文本')
  if (plan.answers.length >= limit) throw new SpecBlocked('已用完五次澄清，请拆分需求或补充工单后重新规划')
  if (plan.answers.some(a => a.question === question.trim())) throw new SpecBlocked('重复询问已回答的问题')
  plan.pending = {questionId:randomUUID(),question:question.trim(),options}
}

export function answer(plan,questionId,value) {
  if (!plan?.pending || plan.pending.questionId !== questionId) throw Error('问题已变更，请重新核对当前问题')
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || value.includes('\0'))
    throw Error('请提供不超过 4096 字符的非空答案')
  plan.answers.push({...plan.pending,answer:value.trim()})
  delete plan.pending
}

// run() receives a pristine copy of the material for one read-only role.
// Neither a checker verdict nor a confidence score is an input to the gate.
export async function planSpec({item,run,checkpoint,repairs}) {
  const plan = item.planning ??= {answers:[]}
  const type = item.type
  delete plan.gate
  const call = async (phase,feedback='',round=0) => {
    const text = await run(phase,plan.spec ?? plan.unresolved ?? plan.draft ?? '',feedback,structuredClone(plan.answers),round)
    if (Buffer.byteLength(text) > 128 * 1024) throw new SpecBlocked('规格阶段输出超过 128 KiB，请拆分需求')
    return text
  }
  if (!plan.draft) {
    const draft = decode(await call('spec'))
    if (!draft || !Object.hasOwn(draft,'goal')) throw new SpecBlocked('起草必须返回包含目标的规格对象')
    plan.draft = JSON.stringify(draft)
    checkpoint('spec-drafted')
  }
  if (plan.pending) return
  // An unanswered field survives retries. Only answer() can advance it.
  async function clarify(step) {
    const source = plan.unresolved ?? plan.draft
    const from = plan.unresolved ? plan.since : 0
    const field = openDecisions(decode(source)).find(path =>
      !plan.answers.slice(from).some(a => a.field === path))
    const feedback = field ? '只能针对该未决字段提出一个问题：' + field : ''
    const reply = decode(await call('clarify',feedback,step))
    if (reply && Object.hasOwn(reply,'question')) {
      ask(reply,plan)
      if (field) plan.pending.field = field
      return
    }
    if (field) throw new SpecBlocked('必须先澄清未决字段 ' + field)
    if (!reply || Object.keys(reply).length !== 1 || !object(reply.spec))
      throw new SpecBlocked('澄清必须返回一个问题或完整规格，不能用结论代替')
    for (const {field} of plan.answers.slice(from)) {
      if (!field) continue
      const value = quotedField(reply.spec,field)
      if (!value?.trim() || value === quotedField(decode(source),field))
        throw new SpecBlocked('未回填已答字段 ' + field)
    }
    delete plan.unresolved
    delete plan.since
    plan.spec = JSON.stringify(reply.spec)
    checkpoint('clarified')
  }
  if (!plan.spec) await clarify(plan.answers.length)
  if (!plan.spec) return
  for (let fixes = 0; ; fixes++) {
    if (openDecisions(decode(plan.spec)).length) {
      plan.unresolved = plan.spec
      plan.since = plan.answers.length
      delete plan.spec
      checkpoint('clarification-required')
      await clarify(plan.answers.length+1)
      return
    }
    const spec = decode(plan.spec)
    const errors = spec ? validateSpec(type,spec) : ['规格须为 JSON 对象']
    const digest = hash(plan.spec)
    if (!errors.length) {
      const review = decode(await call('spec-check','',fixes))
      const gaps = review ? validateReview(spec,review) : ['缺少结构化审查证据']
      if (gaps.length) {
        checkpoint('spec-gate',{digest,ok:false,errors:gaps})
        throw new SpecBlocked('独立审查证据无效：' + gaps.slice(0,4).join('；'))
      }
      plan.gate = {digest,base:item.base,attempt:item.attempt,fixes,findings:review.findings}
      checkpoint('spec-gate',{digest,ok:true,findings:review.findings.length})
      return {spec,digest}
    }
    checkpoint('spec-gate',{digest,ok:false,errors})
    if (fixes >= repairs) throw new SpecBlocked('规格校验不通过：' + errors.slice(0,5).join('；'))
    const next = await call('spec-fix',JSON.stringify({errors}),fixes+1)
    const corrected = decode(next)
    for (const {field} of plan.answers) {
      if (field && quotedField(corrected,field) !== quotedField(spec,field))
        throw new SpecBlocked('修复不得改动已答字段 ' + field)
    }
    plan.spec = corrected ? JSON.stringify(corrected) : next.trim()
    checkpoint('spec-revised',{fixes:fixes+1})
  }
}
