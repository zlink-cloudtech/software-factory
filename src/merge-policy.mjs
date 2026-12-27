// Deterministic merge gate: no model calls, no side effects. The external
// engine owns hard protection; this module only answers whether a candidate
// needs a human before it may be merged automatically.
const MODES = ['auto', 'risk-based', 'manual']
const DEFAULTS = { mode: 'risk-based', maxDiffLines: 400, humanPaths: ['.github/', 'package.json', 'package-lock.json', 'migrations/'] }
const KEYS = ['mode', 'maxDiffLines', 'humanPaths']
const REASONS = ['explicit-human', 'unknown-lines', 'manual-mode', 'human-path', 'diff-limit']

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function humanPath(value) {
  if (typeof value !== 'string' || !value || !value.trim() || /[\u0000-\u001f\u007f]/.test(value) || value.includes('\\')) {
    throw Error('merge.humanPaths 路径无效')
  }
  if (/[*?[\]]/.test(value)) throw Error('merge.humanPaths 不支持通配符')
  if (/^\s|\s$/.test(value)) throw Error('merge.humanPaths 路径段不能有前后空白')
  if (value.startsWith('/') || value.startsWith('~') || /^[A-Za-z]:/.test(value)) {
    throw Error('merge.humanPaths 路径必须是相对路径')
  }
  if (value.endsWith('/')) {
    const parts = value.slice(0, -1).split('/')
    if (parts.some(part => !part || part === '.' || part === '..' || part !== part.trim())) throw Error('merge.humanPaths 目录路径无效')
    return parts.join('/') + '/'
  }
  const parts = value.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part !== part.trim())) throw Error('merge.humanPaths 路径无效')
  return parts.join('/')
}

function filePath(value) {
  if (!value || value.includes('\u0000') || value.includes('\\')) return false
  // A colon before the first slash is a drive prefix on every platform.
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false
  return !value.split('/').some(part => !part || part === '.' || part === '..')
}

// Compare case-insensitively on an NFC-normalized form so real Git paths with
// spaces, tabs, wildcard characters or brackets keep working.
function matchKey(value) {
  return value.normalize('NFC').toLowerCase()
}

export function mergePolicy(config = {}) {
  if (!isObject(config)) throw Error('配置必须是对象')
  if (!Object.hasOwn(config, 'merge')) {
    return { mode: DEFAULTS.mode, maxDiffLines: DEFAULTS.maxDiffLines, humanPaths: [...DEFAULTS.humanPaths] }
  }
  const merge = config.merge
  if (!isObject(merge)) throw Error('merge 必须是对象')
  if (Object.getPrototypeOf(merge) !== Object.prototype && Object.getPrototypeOf(merge) !== null) {
    throw Error('merge 必须是普通对象')
  }
  for (const key of Object.keys(merge)) {
    if (!KEYS.includes(key)) throw Error('merge 含有未知键：' + key)
  }
  const mode = Object.hasOwn(merge, 'mode') ? merge.mode : DEFAULTS.mode
  if (!MODES.includes(mode)) throw Error('merge.mode 无效：' + mode)
  const maxDiffLines = Object.hasOwn(merge, 'maxDiffLines') ? merge.maxDiffLines : DEFAULTS.maxDiffLines
  if (!Number.isSafeInteger(maxDiffLines) || maxDiffLines < 0) throw Error('merge.maxDiffLines 必须是非负安全整数')
  const humanPaths = Object.hasOwn(merge, 'humanPaths') ? merge.humanPaths : DEFAULTS.humanPaths
  if (!Array.isArray(humanPaths)) throw Error('merge.humanPaths 必须是数组')
  const unique = [...new Set(humanPaths.map(humanPath))]
  return { mode, maxDiffLines, humanPaths: unique }
}

export function assessMerge(policy, { files, lines, needsHuman } = {}) {
  if (!isObject(policy) || Object.keys(policy).some(key => !KEYS.includes(key)) ||
      !MODES.includes(policy.mode) || !Number.isSafeInteger(policy.maxDiffLines) ||
      policy.maxDiffLines < 0 || !Array.isArray(policy.humanPaths) ||
      policy.humanPaths.some(p => typeof p !== 'string' || p !== humanPath(p))) {
    throw Error('merge 策略无效')
  }
  if (!Array.isArray(files) || files.length === 0 ||
      files.some(p => typeof p !== 'string' || !filePath(p))) {
    throw Error('files 必须是非空文件路径数组')
  }
  if (lines !== null && (!Number.isSafeInteger(lines) || lines < 0)) {
    throw Error('lines 必须是非负安全整数或 null')
  }
  if (needsHuman !== undefined && typeof needsHuman !== 'boolean') {
    throw Error('needsHuman 必须是布尔值')
  }
  const reasons = []
  if (needsHuman === true) reasons.push('explicit-human')
  if (lines === null) reasons.push('unknown-lines')
  if (policy.mode === 'manual') reasons.push('manual-mode')
  else if (policy.mode === 'risk-based') {
    const matched = files.some(file => {
      const key = matchKey(file)
      return policy.humanPaths.some(path => {
        const target = matchKey(path)
        return target.endsWith('/') ? key.startsWith(target) : key === target
      })
    })
    if (matched) reasons.push('human-path')
    if (lines !== null && lines > policy.maxDiffLines) reasons.push('diff-limit')
  }
  return { mode: policy.mode, reasons, needsHuman: reasons.length > 0 }
}

export { REASONS }
