// Aggregate only repairReview checkpoints, never the authorization journal or worktrees.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const stat = file => lstatSync(file, { throwIfNoEntry: false })
const batchName = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const sha = /^[a-f0-9]{40}$/

function read(file) {
  const info = stat(file)
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1 || info.size > 8 * 1024 * 1024) throw Error()
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof data?.head !== 'string' || !sha.test(data.head)) throw Error()
  return { data, time: info.mtimeMs }
}

function classify(check, review) {
  if (!check || typeof check.data.ok !== 'boolean') throw Error()
  const row = { head: check.data.head.slice(0, 12), checkedAt: new Date(check.time).toISOString() }
  if (!check.data.ok) {
    if (review) throw Error()
    return { ...row, outcome: 'checkFailed' }
  }
  if (!review) return { ...row, outcome: 'noReview' }
  const { head, findings } = review.data
  if (head !== check.data.head || !Array.isArray(findings) ||
      !findings.every(f => typeof f === 'string' && f.trim())) throw Error()
  // A missing AC and its corresponding finding can describe the same failure.
  const count = prefix => findings.filter(f => f.startsWith(prefix)).length
  const high = count('high '), medium = count('medium ')
  return {
    ...row, outcome: findings.length ? 'blocked' : 'clear',
    high, medium, otherSignals: findings.length - high - medium,
    reviewedAt: new Date(review.time).toISOString(),
    reviewMsEstimate: review.time >= check.time ? Math.round(review.time - check.time) : null
  }
}

function summarize(root, repo, number) {
  // Mirror journalKey in src/repair.mjs. Explicit project directory, GitHub PR only.
  const key = createHash('sha256').update(JSON.stringify(['gh', repo.toLowerCase(), number])).digest('hex')
  const dir = join(root, 'repair-' + key)
  const info = stat(dir)
  if (!info) return { number, available: false }
  if (!info.isDirectory()) throw Error()
  const totals = { checkFailed: 0, noReview: 0, blocked: 0, clear: 0 }
  const rows = []
  let unreadable = 0
  for (const batch of readdirSync(dir).filter(n => batchName.test(n)).sort()) {
    const folder = join(dir, batch)
    if (!stat(folder)?.isDirectory()) { unreadable++; continue }
    const files = readdirSync(folder)
    const rounds = new Set(files.map(f => /^([1-5])-(?:check|review)\.json$/.exec(f)?.[1]).filter(Boolean))
    for (const round of rounds) {
      try {
        // Keep retries in separate batches even when their round numbers restart.
        const prefix = join(folder, round + '-')
        const row = classify(read(prefix + 'check.json'), read(prefix + 'review.json'))
        rows.push({ batch, round: Number(round), ...row })
        totals[row.outcome]++
      } catch {
        unreadable++
      }
    }
  }
  rows.sort((a, b) => a.checkedAt.localeCompare(b.checkedAt))
  return { number, available: true, unreadable, totals, rows }
}

const [root, repo, ...args] = process.argv.slice(2)
if (!root || !isAbsolute(root) || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    !args.length || args.some(n => !/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(Number(n)))) {
  console.error('用法 node repairs.mjs 项目状态目录绝对路径 GitHub组织/仓库 PR号 [更多PR号]')
  process.exitCode = 2
} else {
  try {
    if (!stat(root)?.isDirectory()) throw Error()
    const reports = [...new Set(args.map(Number))].map(n => summarize(root, repo, n))
    console.log(JSON.stringify(reports, null, 2))
  } catch {
    console.error('项目状态目录或返修目录无法安全读取，请核对来源和访问权限。')
    process.exitCode = 1
  }
}
