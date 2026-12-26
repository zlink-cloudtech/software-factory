#!/usr/bin/env node
// Lightweight, dependency-free checks for a Node.js >=22 package.
// It only reads repository files: no install, network, credentials or writes.

import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const SKIP = new Set(['.git', '.factory', '.orca', 'node_modules'])

// Node authoring roots: walk the filesystem (not git), so untracked new files
// are checked too. Missing roots contribute nothing (fresh checkout/fixtures).
function mainSources() {
  return ['bin', 'src', 'scripts', 'test']
    .map(dir => join(root, dir))
    .filter(dir => existsSync(dir))
}

function walk(dir, visit) {
  let stat
  try { stat = lstatSync(dir) } catch { return }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, visit)
    else visit(path)
  }
}

const toPosix = path => path.split(sep).join('/')
const rel = path => toPosix(relative(root, path))

function collectSources() {
  const files = new Set()
  for (const base of mainSources()) walk(base, path => {
    if (['.mjs', '.js', '.cjs'].includes(extname(path))) files.add(path)
  })
  return [...files].sort()
}

const files = collectSources()

const errors = []
const fail = (file, message) => errors.push(`${rel(file)}: ${message}`)

if (!existsSync(join(root, 'package.json'))) errors.push('package.json: missing')
else {
  let pkg
  try { pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) }
  catch { errors.push('package.json: invalid JSON') }
  if (pkg && typeof pkg === 'object') {
    if (pkg.scripts?.lint !== 'node scripts/lint.mjs') errors.push('package.json: incorrect lint script')
  }
}


for (const file of files) {
  let source
  try { source = readFileSync(file, 'utf8') } catch (err) { fail(file, `cannot read: ${err.message}`); continue }
  if (source && !source.endsWith('\n')) fail(file, 'missing trailing newline')
  if (/[\t ]+$/m.test(source)) fail(file, 'trailing whitespace')
  const syntax = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 30_000 })
  if (syntax.error || syntax.status !== 0) {
    const detail = (syntax.stderr || syntax.stdout || syntax.error?.message || '').trim().split('\n').slice(0, 3).join(' ')
    fail(file, `syntax error${detail ? ': ' + detail : ''}`)
  }
}

if (errors.length) {
  for (const line of errors.slice(0, 50)) console.error(line)
  if (errors.length > 50) console.error(`... and ${errors.length - 50} more`)
  console.error(`lint failed: ${errors.length} error(s)`)
  process.exitCode = 1
} else {
  console.log(`lint passed: ${files.length} file${files.length === 1 ? '' : 's'}`)
}
