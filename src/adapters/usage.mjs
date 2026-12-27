// Native JSONL is transient. Keep only the final answer and numeric counters,
// never the provider event, tool output, or a JSON.parse error with source text.
const count = value => Number.isSafeInteger(value) && value >= 0

function add(usage, key, value) {
  const prior = usage[key] ?? 0
  usage[key] = count(value) && count(prior + value) ? prior + value : NaN
}

function stepUsage(usage, step) {
  // DSH reports three disjoint input buckets. Codex includes cache hits in
  // input_tokens already. A cache write is input but is not a cache hit.
  const {inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens} = step ?? {}
  add(usage, 'inputTokens', inputTokens)
  add(usage, 'outputTokens', outputTokens)
  if (cacheReadTokens !== undefined) {
    add(usage, 'inputTokens', cacheReadTokens)
    add(usage, 'cachedInputTokens', cacheReadTokens)
  }
  if (cacheWriteTokens !== undefined) add(usage, 'inputTokens', cacheWriteTokens)
}

export function nativeResult(runner, output) {
  const usage = {}
  let text
  let completed = false
  const invalid = () => new Error(`${runner} 未返回有效的完成事件`)
  for (const [line] of output.matchAll(/[^\n]+/g)) {
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) } catch { throw invalid() }
    if (completed || typeof event?.type !== 'string' || event.type === 'error') throw invalid()
    if (runner === 'codex') {
      if (event.type === 'turn.failed') throw invalid()
      if (event.type === 'item.completed') {
        add(usage, 'steps', 1)
        if (event.item?.type === 'agent_message' && event.item.phase !== 'commentary') text = event.item.text
      } else if (event.type === 'turn.completed') {
        completed = true
        usage.inputTokens = event.usage?.input_tokens
        usage.outputTokens = event.usage?.output_tokens
        usage.cachedInputTokens = event.usage?.cached_input_tokens
      }
    } else if (runner === 'dsh') {
      if (event.type === 'status' && event.phase === 'step_end') {
        add(usage, 'steps', 1)
        stepUsage(usage, event.usage)
      } else if (event.type === 'status' && event.phase === 'turn_end' && event.reason?.kind !== 'completed') {
        throw invalid()
      } else if (event.type === 'final') {
        if (event.reason?.kind !== 'completed') throw invalid()
        completed = true
        text = event.text
      }
    }
  }
  if (!completed || typeof text !== 'string' || !text.trim()) throw invalid()
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error(`${runner} 输出超过 1 MiB`)
  // Never turn an absent, partial, or invalid count into an observed zero.
  for (const key of Object.keys(usage)) if (!count(usage[key])) delete usage[key]
  return Object.keys(usage).length ? {text:text.trim(),usage} : {text:text.trim()}
}
