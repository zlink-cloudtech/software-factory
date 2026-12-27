// Shared request builder and strict response parser for Noul probability
// adapters. Network access, credentials and transport policy belong to the
// caller; this module only constructs the request body and validates replies.

export const NOUL_INSTRUCTIONS =
  'Does the change warrant additional specialist review beyond routine human approval? ' +
  'Consider file count, changed lines, unknown binary size and flagged risks. ' +
  'Manual mode alone is not evidence of elevated risk.'

export const MAX_MODEL_LENGTH = 128
const printableModel = /^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))
const own = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined

// A model name must be a non-empty, printable, bounded string. Leading or
// trailing whitespace is rejected; control characters and overlong names are
// rejected. Slashes, versions and interior spaces are allowed.
export const validModelName = value =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_MODEL_LENGTH &&
  value === value.trim() && printableModel.test(value)

// state is already filtered by the caller. The request never contains ticket
// text, paths, diffs, prompts or free-form review notes.
export function buildNoulRequest(model, state) {
  if (!validModelName(model)) throw Error('无效的模型名')
  return {
    model,
    state,
    questions: {
      escalate: {
        type: 'noul',
        instructions: NOUL_INSTRUCTIONS
      }
    }
  }
}

// Responses arrive already decoded; the upper JSON layer decodes exactly once.
// Only plain objects are accepted, never strings, arrays or inherited data.
export function assertPlainObject(value) {
  if (!plain(value)) throw Error('审批建议响应无效')
  return value
}

// Parse the standalone System One root object { model, answers: { escalate } }.
// Only own properties count, so inherited values never act as data, and any
// cross-provider envelope keys (code/data) are rejected.
export function parseNoulResponse(json) {
  try {
    assertPlainObject(json)
    for (const key of ['code', 'data', 'result']) {
      if (Object.hasOwn(json, key)) throw Error()
    }
    const model = own(json, 'model')
    const answers = own(json, 'answers')
    if (!plain(answers)) throw Error()
    const escalate = own(answers, 'escalate')
    if (!plain(escalate)) throw Error()
    const type = own(escalate, 'type')
    const noul = own(escalate, 'noul')
    if (!validModelName(model) || type !== 'noul' ||
        typeof noul !== 'number' || !Number.isFinite(noul) ||
        noul < 0 || noul > 1) {
      throw Error()
    }
    return { model, probability: noul }
  } catch {
    throw Error('审批建议响应无效')
  }
}
