// Spec generation happens once. Subsequent turns work from the saved draft,
// never from a rephrasing of the ticket or an invented operator response.
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { openDecisions, quotedField, validateSpec, validateReview } from './spec-schema.mjs'

import { clarify, decode, SpecBlocked } from './clarification.mjs'
export { answer, SpecBlocked } from './clarification.mjs'

function restrictRepair(before,after,editable,path='spec') {
  if (editable.has(path) || isDeepStrictEqual(before,after)) return
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object' ||
      Array.isArray(before) !== Array.isArray(after) || (Array.isArray(before) && before.length !== after.length))
    throw new SpecBlocked('修复不得改写无关字段 ' + path)
  for (const key of new Set([...Object.keys(before),...Object.keys(after)])) {
    if (!Object.hasOwn(after,key) && editable.has(path+'['+JSON.stringify(key)+']')) continue
    const child = Array.isArray(before) ? path+'['+key+']' : path+'.'+key
    restrictRepair(before[key],after[key],editable,child)
  }
}

const hash = text => createHash('sha256').update(text).digest('hex')
// A registered pre-split plan keeps its tech phase; new plans never generate
// implementation tasks. The flag is derived from durable ticket state only.
export function hasLegacyTechPhase(item) {
  const plan = item.planning
  const spec = plan?.spec
  if (typeof spec !== 'string' || !item.issue?.digest || item.issue.digest !== hash(spec)) return false
  try {
    const parsed = JSON.parse(spec)
    return Array.isArray(parsed?.tasks) && parsed.tasks.length > 0 && plan?.planned === true
  } catch { return false }
}

// run() receives a pristine copy of the material for one read-only role.
// Neither a checker verdict nor a confidence score is an input to the gate.
export async function planSpec({item,run,checkpoint,repairs}) {
  const plan = item.planning ??= {answers:[]}
  const type = item.type
  const legacy = hasLegacyTechPhase(item)
  // Registered tickets from the pre-split flow keep their exact digest.
  if (legacy) plan.planned = true
  else delete plan.planned
  delete plan.gate
  const call = async (phase,feedback='',round=0) => {
    const text = await run(phase,plan.spec ?? plan.unresolved ?? plan.draft ?? '',feedback,structuredClone(plan.answers),round)
    if (Buffer.byteLength(text) > 128 * 1024) throw new SpecBlocked('规格阶段输出超过 128 KiB，请拆分需求')
    return text
  }
  if (!plan.draft) {
    const draft = decode(await call('spec'))
    if (!draft || !Object.hasOwn(draft,'goal')) throw new SpecBlocked('起草必须返回包含目标的规格对象')
    delete draft.tasks
    plan.draft = JSON.stringify(draft)
    checkpoint('spec-drafted')
  }
  if (plan.pending) return
  // Old attempts may contain unstructured output from a failed repair.
  if (plan.spec && !decode(plan.spec)) {
    if (item.issue?.digest) throw new SpecBlocked('已登记规格无法读取，请核对原工单')
    delete plan.spec
  }
  await clarify(plan,call,checkpoint)
  if (!plan.spec) return
  for (let fixes = 0; ; fixes++) {
    const current = decode(plan.spec)
    if (!legacy) {
      // Product Specs never carry implementation tasks; the Technical Plan
      // belongs to the development line and is bound to this digest.
      delete current.tasks
      plan.spec = JSON.stringify(current)
    }
    if (openDecisions(current).length) {
      plan.unresolved = plan.spec
      plan.since = plan.answers.length
      delete plan.spec
      checkpoint('clarification-required')
      await clarify(plan,call,checkpoint)
      return
    }
    if (legacy && !plan.planned) {
      // A registered pre-split ticket still receives its technical handoff.
      const result = decode(await call('tech'))
      if (!result || Object.keys(result).length !== 1 || !Array.isArray(result.tasks))
        throw new SpecBlocked('技术规划只能返回 tasks 数组，不得改写上游需求')
      if (openDecisions(result.tasks).length) throw new SpecBlocked('技术任务仍有未决项，请核对后重试')
      plan.spec = JSON.stringify({...current,tasks:result.tasks})
      plan.planned = true
    }
    const spec = decode(plan.spec)
    const started = performance.now()
    const editable = new Set()
    const errors = validateSpec(type,spec,editable,{legacy:legacy && plan.planned === true})
    const digest = hash(plan.spec)
    const durationMs = performance.now() - started
    if (!errors.length) {
      const review = decode(await call('spec-check','',fixes))
      const checking = performance.now()
      const gaps = review ? validateReview(spec,review,type) : ['缺少结构化审查证据']
      const elapsed = durationMs + (performance.now() - checking)
      if (gaps.length) {
        checkpoint('spec-gate',{digest,ok:false,errors:gaps,durationMs:elapsed})
        throw new SpecBlocked('独立审查证据无效：' + gaps.slice(0,4).join('；'))
      }
      plan.gate = {digest,base:item.base,attempt:item.attempt,fixes,findings:review.findings}
      checkpoint('spec-gate',{digest,ok:true,durationMs:elapsed,findings:review.findings.length})
      return {spec,digest}
    }
    checkpoint('spec-gate',{digest,ok:false,errors,durationMs})
    if (fixes >= repairs) throw new SpecBlocked('规格校验不通过：' + errors.slice(0,5).join('；'))
    const next = await call('spec-fix',JSON.stringify({errors,editable:[...editable]}),fixes+1)
    const corrected = decode(next)
    for (const {field} of plan.answers) {
      if (field && quotedField(corrected,field) !== quotedField(spec,field))
        throw new SpecBlocked('修复不得改动已答字段 ' + field)
    }
    if (!corrected) throw new SpecBlocked('修复必须返回规格对象')
    restrictRepair(spec,corrected,editable)
    if (openDecisions(corrected.tasks).length) throw new SpecBlocked('修复不得创建未决技术任务')
    plan.spec = JSON.stringify(corrected)
    checkpoint('spec-revised',{fixes:fixes+1})
  }
}
