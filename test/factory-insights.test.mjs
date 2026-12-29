import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../.agents/skills/factory-insights/scripts/repairs.mjs', import.meta.url))
const head = 'a'.repeat(40)
const check = { head, ok: true }
const review = { head, findings: [], evidence: 'private-sample' }

function sample(t) {
  const root = mkdtempSync(join(tmpdir(), 'factory-insights-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const key = createHash('sha256').update(JSON.stringify(['gh', 'example/repo', 17])).digest('hex')
  const dir = join(root, 'repair-' + key)
  mkdirSync(dir)
  function batch() {
    const folder = join(dir, randomUUID())
    mkdirSync(folder)
    return (name, data, time = 100) => {
      const file = join(folder, name + '.json')
      if (data === undefined) return file
      writeFileSync(file, JSON.stringify(data))
      utimesSync(file, time, time)
      return file
    }
  }
  function report() {
    const raw = execFileSync(process.execPath, [script, root, 'Example/Repo', '17', '17', '18'], { encoding: 'utf8' })
    assert.ok(!raw.includes('private-sample') && !raw.includes(root))
    const reports = JSON.parse(raw)
    assert.equal(reports.length, 2)
    assert.deepEqual(reports[1], { number: 18, available: false })
    return reports[0]
  }
  return { batch, report }
}

test('insights distinguishes resumed rounds, failed checks and outstanding reviews without reproducing text', t => {
  const { batch, report } = sample(t)
  const first = batch(), next = batch()
  first('1-check', check)
  first('1-review', { ...review, findings: ['high private-sample', 'AC1 private-sample', 'medium private-sample'] }, 103)
  first('2-check', { head, ok: false })
  next('1-check', check, 150)
  next('1-review', review, 149)
  next('2-check', check, 200)
  const { totals, rows, unreadable } = report()
  assert.deepEqual(totals, { blocked: 1, clear: 1, checkFailed: 1, noReview: 1 })
  assert.equal(unreadable, 0)
  const blocked = rows.find(row => row.outcome === 'blocked')
  const clear = rows.find(row => row.outcome === 'clear')
  assert.notEqual(blocked.batch, clear.batch)
  assert.deepEqual([blocked.high, blocked.medium, blocked.otherSignals], [1, 1, 1])
  assert.equal(blocked.reviewMsEstimate, 3000)
  assert.equal(clear.reviewMsEstimate, null)
})

test('insights excludes mismatched, orphaned, malformed and linked receipts from success counts', t => {
  const { batch, report } = sample(t)
  const write = batch()
  write('1-check', check)
  write('1-review', { ...review, head: 'b'.repeat(40) })
  write('2-review', review)
  write('3-check', check)
  writeFileSync(write('3-review'), '{')
  symlinkSync(write('1-check'), write('4-check'))
  write('5-check', check)
  write('5-review', { ...review, findings: [null] })
  const result = report()
  assert.equal(result.unreadable, 5)
  assert.equal(result.rows.length, 0)
  assert.equal(result.totals.clear, 0)
})
