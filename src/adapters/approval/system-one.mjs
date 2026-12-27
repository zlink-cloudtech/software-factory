// System One approval advice adapter. Sends a Noul question and parses the
// answer from the response root: { model, answers: { escalate } }.
import { buildNoulRequest, parseNoulResponse } from './noul.mjs'

export const endpoint = 'https://system-one.dev/v1/systemone'
export const keyEnv = 'SYSTEM_ONE_API_KEY'

export function build(model, state) {
  return buildNoulRequest(model, state)
}

// The response must be the standalone root object; a cross-provider envelope
// carrying code/data/result is rejected. Inherited values are never data.
export function parse(json) {
  return parseNoulResponse(json)
}
