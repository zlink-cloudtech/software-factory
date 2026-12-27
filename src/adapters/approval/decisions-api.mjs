// Decisions API approval advice adapter. Responses are decoded once by the
// upper layer; this adapter only accepts the fixed success envelope
// { code: 0, data: { result: { model, answers: { escalate } } } }.
import { assertPlainObject, buildNoulRequest, parseNoulResponse } from './noul.mjs'

export const endpoint = 'https://decisions-api.dev/v1/systemone'
export const keyEnv = 'DECISIONS_API_KEY'

export function build(model, state) {
  return buildNoulRequest(model, state)
}

export function parse(json) {
  const envelope = assertPlainObject(json)
  if (!Object.hasOwn(envelope, 'code') || envelope.code !== 0 ||
      !Object.hasOwn(envelope, 'data') ||
      ['result','model','answers'].some(key => Object.hasOwn(envelope, key))) {
    throw Error('审批建议响应无效')
  }
  const data = assertPlainObject(envelope.data)
  if (!Object.hasOwn(data, 'result')) throw Error('审批建议响应无效')
  return parseNoulResponse(data.result)
}
