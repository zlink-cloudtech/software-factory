import test from 'node:test'
import assert from 'node:assert/strict'
import { assessMerge, mergePolicy } from '../src/merge-policy.mjs'

const input = (extra = {}) => ({ files: ['src/app.mjs'], lines: 10, needsHuman: false, ...extra })

test('mergePolicy returns defaults when merge is absent', () => {
  assert.deepEqual(mergePolicy(), {
    mode: 'risk-based', maxDiffLines: 400,
    humanPaths: ['.github/', 'package.json', 'package-lock.json', 'migrations/']
  })
  assert.deepEqual(mergePolicy({ runner: 'codex' }), mergePolicy())
  assert.notEqual(mergePolicy().humanPaths, mergePolicy().humanPaths)
})

test('mergePolicy accepts partial and full objects', () => {
  assert.deepEqual(mergePolicy({ merge: { mode: 'manual' } }), { ...mergePolicy(), mode: 'manual' })
  assert.deepEqual(mergePolicy({ merge: { maxDiffLines: 0 } }).maxDiffLines, 0)
  const policy = mergePolicy({
    merge: { mode: 'auto', maxDiffLines: 12, humanPaths: ['a/b.js', 'dir/', 'a/b.js', 'dir/'] }
  })
  assert.deepEqual(policy.humanPaths, ['a/b.js', 'dir/'])
})

test('mergePolicy rejects invalid modes, keys, limits, paths and values', () => {
  for (const merge of [
    null, [], 'auto', 1,
    { mode: 'risky' }, { mode: '' }, { mode: 1 }, { mode: null },
    { unknown: true }, { mode: 'auto', extra: 1 },
    { maxDiffLines: -1 }, { maxDiffLines: 1.5 }, { maxDiffLines: '400' }, { maxDiffLines: Infinity },
    { maxDiffLines: Number.MAX_SAFE_INTEGER + 1 }, { maxDiffLines: NaN },
    { humanPaths: 'src/' }, { humanPaths: [''] }, { humanPaths: ['  '] }, { humanPaths: [4] },
    { humanPaths: ['/abs/path'] }, { humanPaths: ['../up'] }, { humanPaths: ['a/../b'] },
    { humanPaths: ['a/./b'] }, { humanPaths: ['a\\b'] }, { humanPaths: ['a\nb'] },
    { humanPaths: ['a\u0000b'] }, { humanPaths: ['.'] }, { humanPaths: ['./'] },
    { humanPaths: ['C:/x'] }, { humanPaths: ['~/x'] }, { humanPaths: ['a//b'] },
    { humanPaths: ['src/**'] }, { humanPaths: ['src/*.js'] }, { humanPaths: ['package*.json'] },
    { humanPaths: ['a?.js'] }, { humanPaths: ['a[0-9].js'] }, { humanPaths: ['a/]b'] },
    { humanPaths: ['src/**/'] }, { humanPaths: ['migrations/ '] }, { humanPaths: [' migrations/'] },
    { humanPaths: ['foo/ /bar'] }, { humanPaths: ['foo /bar'] }, { humanPaths: ['foo/ bar'] },
    { humanPaths: ['a\tb'] }, { humanPaths: ['a\u007fb'] }
  ]) {
    assert.throws(() => mergePolicy({ merge }), /merge/, JSON.stringify(merge))
  }
})

test('humanPaths keeps normal interior spaces while files may contain wildcard characters', () => {
  const policy = mergePolicy({ merge: { humanPaths: ['docs/my file.md', 'my dir/'] } })
  assert.deepEqual(policy.humanPaths, ['docs/my file.md', 'my dir/'])
  assert.deepEqual(assessMerge(policy, input({ files: ['docs/my file.md'] })).reasons, ['human-path'])
  assert.deepEqual(assessMerge(policy, input({ files: ['my dir/a.txt'] })).reasons, ['human-path'])
  // Restrictions on configured humanPaths are not imposed on real Git file names.
  const wildcardFiles = assessMerge(policy, input({ files: ['src/[id].js', 'src/a b.js', 'src/**'] }))
  assert.deepEqual(wildcardFiles.reasons, [])
  const defaults = mergePolicy()
  assert.deepEqual(assessMerge(defaults, input({ files: ['src/a*.js'] })).reasons, [])
  assert.deepEqual(assessMerge(defaults, input({ files: ['.github/[bot].yml'] })).reasons, ['human-path'])
})

test('risk-based flags matching files, the limit and unknown lines', () => {
  const policy = mergePolicy()
  const base = assessMerge(policy, input())
  assert.deepEqual(base, { mode: 'risk-based', reasons: [], needsHuman: false })

  const atLimit = assessMerge(policy, input({ lines: 400 }))
  assert.equal(atLimit.needsHuman, false)
  assert.deepEqual(atLimit.reasons, [])
  const over = assessMerge(policy, input({ lines: 401 }))
  assert.deepEqual(over, { mode: 'risk-based', reasons: ['diff-limit'], needsHuman: true })

  // Directory prefixes require the trailing slash; files match exactly.
  const prefix = assessMerge(policy, input({ files: ['migrations/001.sql'], lines: 1 }))
  assert.deepEqual(prefix.reasons, ['human-path'])
  for (const file of ['package.json', '.github/workflows/ci.yml', 'migrations/a/b.sql']) {
    assert.deepEqual(assessMerge(policy, input({ files: ['src/x.js', file] })).reasons, ['human-path'], file)
  }
  for (const file of ['package.json.bak', 'pkg/package.json', 'migrations', 'migrations.md',
    'docs/package.json']) {
    assert.equal(assessMerge(policy, input({ files: [file], lines: 1 })).needsHuman, false, file)
  }

  // Reasons are fixed codes, never the inspected paths, and all matches collect.
  const many = assessMerge(policy, input({ files: ['package.json', 'migrations/x.sql'], lines: 900 }))
  assert.deepEqual(many.reasons, ['human-path', 'diff-limit'])
  assert.ok(!many.reasons.join(',').includes('package.json'))
})

test('unknown line counts and explicit human requests force human in every mode', () => {
  for (const mode of ['auto', 'risk-based', 'manual']) {
    const policy = mergePolicy({ merge: { mode } })
    const unknown = assessMerge(policy, input({ lines: null }))
    assert.equal(unknown.needsHuman, true)
    assert.ok(unknown.reasons.includes('unknown-lines'))
    const explicit = assessMerge(policy, input({ needsHuman: true }))
    assert.equal(explicit.needsHuman, true)
    assert.ok(explicit.reasons.includes('explicit-human'))
    assert.equal(assessMerge(policy, input({ needsHuman: undefined })).mode, mode)
  }
})

test('auto mode merges unless unknown lines or an explicit request applies', () => {
  const policy = mergePolicy({ merge: { mode: 'auto' } })
  const ok = assessMerge(policy, input({ files: ['package.json', 'migrations/x.sql'], lines: 9999 }))
  assert.deepEqual(ok, { mode: 'auto', reasons: [], needsHuman: false })
  assert.deepEqual(assessMerge(policy, input({ lines: null })),
    { mode: 'auto', reasons: ['unknown-lines'], needsHuman: true })
  assert.deepEqual(assessMerge(policy, input({ needsHuman: true })),
    { mode: 'auto', reasons: ['explicit-human'], needsHuman: true })
  assert.deepEqual(assessMerge(policy, input({ lines: null, needsHuman: true })).reasons,
    ['explicit-human', 'unknown-lines'])
})

test('manual mode always needs a human', () => {
  const policy = mergePolicy({ merge: { mode: 'manual' } })
  assert.deepEqual(assessMerge(policy, input()), { mode: 'manual', reasons: ['manual-mode'], needsHuman: true })
  assert.deepEqual(assessMerge(policy, input({ files: ['package.json'], lines: 9999, needsHuman: true })).reasons,
    ['explicit-human', 'manual-mode'])
  assert.deepEqual(assessMerge(policy, input({ lines: null })).reasons, ['unknown-lines', 'manual-mode'])
})

test('assessMerge rejects malformed input instead of allowing it', () => {
  const policy = mergePolicy()
  for (const args of [
    undefined, {}, { files: [], lines: 1 }, { files: 'a', lines: 1 }, { files: [1], lines: 1 },
    { files: [''], lines: 1 }, { files: ['./package.json'], lines: 1 }, { files: ['a/./b.js'], lines: 1 },
    { files: ['pkg/../package.json'], lines: 1 }, { files: ['../package.json'], lines: 1 },
    { files: ['/package.json'], lines: 1 }, { files: ['a//b.js'], lines: 1 },
    { files: ['a\\b.js'], lines: 1 }, { files: ['a.js\u0000'], lines: 1 },
    { files: ['src/a.js'], lines: 1, needsHuman: 'yes' },
    { files: ['a'], lines: -1 }, { files: ['a'], lines: NaN }, { files: ['a'], lines: Infinity },
    { files: ['a'], lines: 1.5 }, { files: ['a'], lines: '3' }
  ]) {
    assert.throws(() => assessMerge(policy, args), undefined, JSON.stringify(args))
  }
})

test('files accepts real Git names while paths are validated as relative Git paths', () => {
  const policy = mergePolicy()
  for (const file of ['my file.md', 'a\tb.js', 'src/[id].js', 'src/*.js', 'src/a?b', 'src/**', 'src/a:b.js']) {
    assert.deepEqual(assessMerge(policy, input({ files: [file] })).reasons, [], file)
  }
  // Absolute, dot-segment and NUL-containing paths never silently count as low risk.
  for (const file of ['/package.json', './package.json', 'pkg/../package.json', 'src/./x.js', 'src//x.js', 'src/x.js\u0000', 'C:/package.json', '.github/']) {
    assert.throws(() => assessMerge(policy, input({ files: ['src/ok.js', file] })), undefined, file)
  }
  // Configured humanPaths restrictions still apply only to the config side.
  const configured = mergePolicy({ merge: { humanPaths: ['docs/my file.md'] } })
  assert.deepEqual(assessMerge(configured, input({ files: ['docs/my file.md', 'src/[id].js'] })).reasons, ['human-path'])
})

test('risk-based matching is case-insensitive and NFC-normalized on both sides', () => {
  const policy = mergePolicy()
  for (const file of ['Package.json', 'PACKAGE.JSON', '.GitHub/workflows/x', 'MIGRATIONS/001.sql']) {
    assert.deepEqual(assessMerge(policy, input({ files: ['src/x.js', file] })).reasons, ['human-path'], file)
  }
  const nfd = 'caf\u0065\u0301/file.md'
  const nfc = 'caf\u00e9/file.md'
  const configured = mergePolicy({ merge: { humanPaths: [nfd] } })
  assert.deepEqual(assessMerge(configured, input({ files: [nfc] })).reasons, ['human-path'])
  const dirPolicy = mergePolicy({ merge: { humanPaths: ['Dír/'] } })
  assert.deepEqual(assessMerge(dirPolicy, input({ files: ['dÍr/x.js'] })).reasons, ['human-path'])
})

test('assessMerge rejects malformed policies instead of allowing them', () => {
  for (const bad of [
    null, {}, { mode: 'auto' },
    { mode: 'auto', maxDiffLines: -1, humanPaths: [] },
    { mode: 'auto', maxDiffLines: 1, humanPaths: ['/abs'] },
    { mode: 'auto', maxDiffLines: 1, humanPaths: ['a\\b'] },
    { mode: 'auto', maxDiffLines: 1, humanPaths: 'package.json' },
    { mode: 'bogus', maxDiffLines: 1, humanPaths: [] }
  ]) {
    assert.throws(() => assessMerge(bad, input()), undefined, JSON.stringify(bad))
  }
})

test('the policy decision is deterministic and does not mutate its inputs', () => {
  const config = { merge: { humanPaths: ['package.json'] } }
  const policy = mergePolicy(config)
  const args = { files: ['package.json'], lines: 500, needsHuman: false }
  const snapshot = JSON.stringify({ policy, args })
  assert.deepEqual(assessMerge(policy, args), assessMerge(policy, args))
  assert.equal(JSON.stringify({ policy, args }), snapshot)
})
