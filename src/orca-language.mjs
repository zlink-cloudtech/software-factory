import { planningEntry } from './spec-schema.mjs'

// Interpret the current owner's text only. The caller still has to verify the
// original room, event, active question and outstanding confirmation.
const chat = () => ({kind:'chat'})
const ticket = /^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i

function status(text) {
  const query = text.replace(/[？?。!！.]+$/u,'').trim()
  const marker = /(?:查询|查看|查一下|查)?(?:当前)?(?:进度|状态)(?:怎么样了?|如何|是什么|呢|了)?|\b(?:status|progress)(?:\s+(?:of|for|on))?\b/iu
  const issue = /^(?:issue\s*#?|#)\s*([1-9]\d{0,14})$/i
  if (!marker.test(query) && !issue.test(query) && !/^(?:查(?:看|询|一下)?|check\b)\s*(?:issue\b|#|ORCA-)/i.test(query)) return
  const ref = query.replace(marker,' ').trim()
    .replace(/^(?:请|帮我|please\b)?\s*(?:查询|查看|查一下|查|check\b|show\b)?\s*(?:工单|ticket\b|[：:])?\s*/i,'')
    .replace(/的$/u,'').trim()
  const number = issue.exec(ref)
  if (number) return {kind:'status',ref:'#'+number[1]}
  if (ticket.test(ref)) return {kind:'status',ref}
  return {kind:'status'}
}

function answer(text) {
  const target = /^(?:工单\s*)?(ORCA-[a-z0-9_-]{1,75})(?=$|[\s:：,，])/i.exec(text)
  const result = {kind:'answer',answers:[]}
  if (target) {
    result.ref = target[1]
    text = text.slice(target[0].length).replace(/^[\s:：,，]+/u,'')
    if (!text) return result
  }
  const round = /^(?:R([1-9]\d{0,5})\b|第\s*([1-9]\d{0,5})\s*轮)[\s:：,，]*/i.exec(text)
  if (round) {
    result.round = Number(round[1] ?? round[2])
    text = text.slice(round[0].length)
  }
  const label = /^(?:我的回答|回答|答复|答|my answer|answers?)(?:[：:]\s*|\s+)/i.exec(text)
  if (label) text = text.slice(label[0].length).trim()
  if (/(?:^|\s)(?:ORCA-[a-z0-9_-]+|R\d+|第\d+轮)(?:\s|$)/i.test(text)) return
  const keys = [...text.matchAll(/(?:^|[\s,，;；])(?:Q(\d+)|第(\d+)题)(?=[\s:：]|$)[：:]?/gi)]
  if (!keys.length) {
    if (!label || !text || /^[QR]\d|^(?:my|the|this) question\b/i.test(text)) return
    result.answers.push({value:text})
    return result
  }
  if (keys[0].index || keys.length > 5) return
  for (const [i,key] of keys.entries()) {
    const index = Number(key[1] ?? key[2])
    const value = text.slice(key.index+key[0].length,keys[i+1]?.index).trim()
    if (!/^[1-5]$/.test(key[1] ?? key[2]) || !value || result.answers.some(a=>a.index===index)) return chat()
    result.answers.push({index,value})
  }
  return result
}

const chinese = /^(?:请|帮我|请帮我|我要)?(?:提交(?:一个|一条|个)?需求|新增需求|提个需求|创建工单|登记需求|需求[：:])/
const english = /^(?:please\s+)?(?:submit|file|create)\s+(?:an?\s+)?(?:new\s+)?(?:feature request|requirement|request|ticket|issue)\b/i
export function explicitRequest(text) {
  text=text.trim()
  return chinese.test(text) || english.test(text) || /^(?:feat|bug|doc|refactor)\s*[:：]/i.test(text)
}

function request(text) {
  const prefix = chinese.exec(text) ?? english.exec(text)
  const body = text.slice(prefix?.[0].length ?? 0).replace(/^[\s:：]+/u,'')
  const direct = /^(?:请|帮我|请帮我)?(?:新增|增加|添加|实现|修复|重构|补充|完善)/.test(body) ||
    /^[\w .\p{Script=Han}-]{1,70}(?:需要|必须)\s*(?:支持|新增|增加|提供|实现|允许)/u.test(body) ||
    /^(?:please\s+)?(?:add|implement|fix|refactor|document)\s+|^[\w .-]{1,70}\bneeds? to support\b/i.test(body)
  const possible = /^(?:希望|我希望|想要|最好|建议|可以考虑|支持|有个需求)|\b(?:would like|would be nice|could use|suggest)\b/i
  const shorthand = /^(feat|bug|doc|refactor)\s*[:：]/i.exec(body)
  if (!prefix && !shorthand && !direct && !possible.test(body)) return
  if (prefix && /^(?:后|的|流程|步骤|示例|教程|方法|说明|时)/u.test(body)) return chat()
  let type = shorthand?.[1].toLowerCase()
  let entry
  const content = body.replace(/(?:^|\s)(?:--)?(type|entry|类型|入口)(?:\s*[=：:]\s*|\s+)(\S+)/gi,(_,key,value)=>{
    if (/^(?:type|类型)$/i.test(key)) type = type ? 'invalid' : value.toLowerCase()
    else entry = entry ? 'invalid' : value.toLowerCase()
    return ' '
  }).slice(shorthand?.[0].length ?? 0).trim()
  if (!/[\p{L}\p{N}]/u.test(content) || /(?:--(?:entry|type)\b|(?:type|entry|类型|入口)[=：:])/i.test(content)) return chat()
  if (type && !/^(?:feat|doc|bug|refactor)$/.test(type)) return chat()
  type ??= /重构|\brefactor\b/i.test(content) ? 'refactor' :
    /修复|报错|崩溃|\b(?:bug|fix|crash)\b/i.test(content) ? 'bug' :
    /文档|手册|\b(?:docs?|document|readme|documentation)\b/i.test(content) ? 'doc' : 'feat'
  const kind = prefix || shorthand || (direct && !possible.test(body)) ? 'submit' : 'propose'
  try { return {kind,type,entry:planningEntry(type,entry)} }
  catch { return chat() }
}

export function intent(text) {
  if (typeof text !== 'string' || text.length > 8192 || /[\p{Cf}\p{Cs}\0]/u.test(text)) return chat()
  text = text.trim()
  if (!text || /^(?:[>"'“‘「『`@]|转发|引用|例如|示例)|\n\s*>|\bSF_[a-f0-9]{32}\b/iu.test(text)) return chat()
  const confirmation = /^(?:确认提交|确认建单|confirm(?: (?:submission|submit))?)(?:[ \t]+([a-f0-9]{8}))?[。.!！]?$/i.exec(text)
  if (confirmation) return confirmation[1] ? {kind:'confirm',code:confirmation[1].toUpperCase()} : {kind:'confirm'}
  if (/^(?:取消(?:提交|建单)?|cancel(?: submission)?)[。.!！]?$/i.test(text)) return {kind:'cancel'}
  // A question number alone does not make a consultation an answer.
  const question = /[?？]|如何|怎么|是否|能否|可否|什么|吗|能不能|\b(?:how|why|should|can we|can you)\b/i
  const discussion = /例子|^(?:请问|咨询|请教|讨论|如果|假如|听说|据说|\b(?:if|suppose|imagine)\b)/i
  const reported = /转述|引用|转发|说(?!明|法)|声称|表示|提到|认为|听闻|原话|\b(?:said|says?|reported|mentioned|told|according to)\b/i
  const completed = /(?:新增|增加|添加|实现|修复|重构|补充|完善|提交|回答)(?:了|过(?!期)|完|成功|好了)|已(?:经|完成|处理|提交|回答)|\b(?:already|done|completed)\b/i
  const veto = /(?:别|不|无需|请勿|不要|不用|禁止|不必)(?:再|帮我|自动)?(?:提交|建单|创建工单|入队|登记|回答|作答|答复)|\b(?:do not|don['’]t|never) (?:submit|file|answer|create)\b/i
  if (reported.test(text) || completed.test(text) || veto.test(text)) return chat()
  if (question.test(text) || discussion.test(text)) return status(text) ?? chat()
  const reply = answer(text)
  if (reply) return reply
  const negative = /不是|不要|不必|不用|无需|不想|不需要|请勿|暂缓|禁止|取消|\b(?:not|never|don['’]t)\b/i
  if (negative.test(text)) return chat()
  if (/派单|派工|审批|批准|自动合并|直接合并|\b(?:approve|merge|dispatch|assign)\b/i.test(text)) return chat()
  return request(text) ?? status(text) ?? chat()
}

// Keep the owner's own words. Only positional answers get a preview, never
// inferred option numbers or a model's paraphrase of the owner's decision.
export function casualAnswers(text) {
  text=text.trim()
  if (!text || text.length>8192 || /[\p{Cf}\p{Cs}\0?？]|^(?:[>"'“‘「『`@]|转发|引用|例如|示例)|\n\s*>|\b(?:SF_|ORCA-|Q\d|R\d)|(?:^|\s)第\d+题/iu.test(text)) return
  if (explicitRequest(text)) return
  text=text.replace(/^(?:回答|答复|我的回答|answers?)[:：]\s*/i,'')
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  if (!lines.length || lines.length>5 || /^(?:hi|hello|你好|谢谢|收到|好的|取消|确认|ok|yes|no|thanks?|help|spec show)[。.!！]?$/i.test(text)) return
  const values=[]
  for (const [i,line] of lines.entries()) {
    const prefix=/^(?:[-*•]\s+|(\d+)(?:[、）)]\s*|[.．]\s+))/.exec(line)
    if (prefix?.[1] && Number(prefix[1])!==i+1) return
    const value=line.slice(prefix?.[0].length??0).trim()
    if (!value || value.length>4096) return
    values.push(value)
  }
  return values
}
