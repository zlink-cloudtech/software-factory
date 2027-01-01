import { execFile, spawnSync } from 'node:child_process'
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify, TextDecoder } from 'node:util'
import { checkCommands, limits } from '../contract.mjs'
import { abortIfNeeded, ensure, FactoryError } from '../core/errors.mjs'
import { digest } from '../identity.mjs'

const runFile = promisify(execFile)
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const stat = path => lstatSync(path, { throwIfNoEntry: false })
// Git derives a regular file's mode from the owner's execute bit alone.
const gitExecutable = info => Boolean(info.mode & 0o100)
const gitOptions = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.untrackedCache=false',
  '-c', 'core.fileMode=true', '-c', 'core.attributesFile=/dev/null']
const ignoredDirs = /^(?:node_modules|vendor|dist|coverage|__pycache__)$/i
const confidential = /^(?:credentials?|secrets?|passwords?|id_(?:rsa|ed25519|ecdsa|dsa))(?:\.|$)|\.(?:pem|key|p12|pfx|kdbx)$/i
const protectedFile = /(^|\/)(?:agents(?:\.[\w-]+)?\.md|claude(?:\.local)?\.md|package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$|^scripts\/check$/i

function decode(bytes) {
  try { return decoder.decode(bytes) }
  catch { throw new FactoryError('UNSAFE_PATH') }
}

function gitContext(root) {
  // A parent Git command may have exported a different index or worktree.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return { cwd: root, env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C' },
    timeout: 10_000, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' }
}

export function permitted(path, write = false) {
  // DSH expands a leading ~ before resolving a path against the project.
  if (typeof path !== 'string' || !path || path.length > 512 || isAbsolute(path) ||
    /^~(?:\/|$)/.test(path) || /[\\:\u0000-\u001f\u007f]/u.test(path) || !path.isWellFormed()) return false
  if (path.split('/').some(part => !part || part.startsWith('.') || ignoredDirs.test(part) || confidential.test(part))) return false
  return !write || !protectedFile.test(path)
}

function inspect(root, path, write = false) {
  ensure(permitted(path, write), 'UNSAFE_PATH')
  let file = root
  const parts = path.split('/')
  for (const [i, part] of parts.entries()) {
    file = join(file, part)
    const info = stat(file)
    if (!info) return null
    if (i === parts.length - 1) {
      ensure(info.isFile() && info.nlink === 1 && info.size <= limits.fileBytes, 'UNSAFE_PATH')
      ensure(realpathSync(file) === file, 'UNSAFE_PATH')
      accessSync(file, constants.R_OK)
      return info
    }
    ensure(info.isDirectory(), 'UNSAFE_PATH')
  }
}

function regularBytes(root, path, info = inspect(root, path)) {
  ensure(info, 'UNSAFE_PATH')
  const data = readFileSync(join(root, path))
  ensure(data.length <= limits.fileBytes && !data.includes(0), 'UNSAFE_PATH')
  decode(data)
  return data
}

function selectCommand(root, tracked) {
  if (tracked.has('scripts/check')) {
    const script = decode(regularBytes(root, 'scripts/check'))
    ensure(script.split('\n').some(line => /^\s*[^\s#]/u.test(line)), 'CHECK_MISSING')
    return checkCommands[0]
  }
  if (tracked.has('package.json')) {
    const bytes = regularBytes(root, 'package.json')
    let pkg
    try { pkg = JSON.parse(decode(bytes)) } catch { throw new FactoryError('CHECK_MISSING') }
    const has = key => typeof pkg?.scripts?.[key] === 'string' && pkg.scripts[key].trim()
    if (has('check')) return checkCommands[1]
    if (has('test')) return checkCommands[2]
  }
  throw new FactoryError('CHECK_MISSING')
}

export function workspaceAt(directory) {
  const root = realpathSync(directory)
  const requestedRoot = resolve(directory)
  const options = gitContext(root)
  async function git(args, signal, { input, code = 'GIT_FAILURE', maxBuffer = options.maxBuffer } = {}) {
    // Even status can start a configured clean/process filter. Override only
    // the driver settings, without reading command strings or running them.
    const diff = args[0] === 'diff'
    if (args[0] === 'status') {
      const keys = await git(['config', '--null', '--name-only', '--list'], signal)
      const overrides = []
      for (const key of new Set(keys.split('\0'))) {
        if (!/^filter\..*\.(clean|process|required)$/i.test(key)) continue
        ensure(!key.includes('='), 'GIT_FAILURE')
        overrides.push('-c', key + (/\.required$/i.test(key) ? '=false' : '='))
      }
      args = [...overrides, ...args]
    }
    // --no-index still applies project filters, ident expansion, encodings
    // and line-ending rules if Git discovers the repository. Compare raw text.
    const env = diff ? { ...options.env, GIT_DIR: '/dev/null', GIT_ATTR_NOSYSTEM: '1',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } : options.env
    let output, inputFailed
    try {
      const job = runFile('git', [...gitOptions, ...args], { ...options, env, signal, maxBuffer })
      if (input !== undefined) job.child.stdin?.on('error', () => { inputFailed = true }).end(input)
      output = (await job).stdout
    } catch (e) {
      abortIfNeeded(signal)
      if (diff && e.code === 1) output = e.stdout
      else if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new FactoryError('LIMIT')
      else throw new FactoryError(code)
    }
    ensure(!inputFailed, code)
    return decode(output)
  }

  async function baselineText(head, path, signal) {
    const text = await git(['cat-file', 'blob', head + ':' + path], signal, { maxBuffer: limits.fileBytes })
    ensure(!text.includes('\0'), 'UNSAFE_PATH')
    return text
  }

  async function assertRoot(signal) {
    abortIfNeeded(signal)
    const directory = await git(['rev-parse', '--show-toplevel'], signal, { code: 'NOT_GIT_ROOT' })
    ensure(directory === root + '\n', 'NOT_GIT_ROOT')
  }

  async function snapshot(signal) {
    await assertRoot(signal)
    const head = (await git(['rev-parse', '--verify', 'HEAD'], signal, { code: 'NOT_GIT_ROOT' })).trim()
    const branch = (await git(['rev-parse', '--symbolic-full-name', 'HEAD'], signal)).trim()
    const index = await git(['ls-files', '-v', '--stage', '-z'], signal)
    const tracked = new Map()
    for (const row of index.split('\0')) {
      if (!row) continue
      // Unmerged, sparse and assume-unchanged entries can hide tracked edits.
      const entry = /^H ([0-7]{6}) [a-f0-9]+ 0\t/.exec(row)
      ensure(entry, 'DIRTY')
      tracked.set(row.slice(entry[0].length), entry[1] === '100755')
    }
    const baseline = { head, branch, index: digest(index) }
    const status = await git(['status', '--porcelain=v1', '-z', '-uall', '--no-renames', '--ignore-submodules=none'], signal)
    const rows = status.split('\0').filter(Boolean)
    ensure(rows.length <= limits.maxFiles, 'LIMIT')
    const files = []
    for (const row of rows) {
      ensure(row.startsWith(' M ') || row.startsWith('?? '), 'DIRTY')
      const path = row.slice(3)
      const info = inspect(root, path, true)
      const bytes = regularBytes(root, path, info)
      if (tracked.has(path)) await baselineText(head, path, signal)
      files.push({ path, digest: digest(bytes), executable: gitExecutable(info) })
    }
    files.sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1)
    const fingerprint = digest(JSON.stringify([baseline, files]))
    abortIfNeeded(signal)
    return { baseline, fingerprint, files, tracked }
  }

  // A child reads tracked files and this run's new files. Hidden paths,
  // ignored inputs and filesystem links stay out of the model's tools.
  function view(snapshot) {
    const visible = new Set([...snapshot.tracked.keys(), ...snapshot.files.map(f => f.path)].filter(p => permitted(p)))
    const writes = new Map()
    const modes = new Map()
    const patches = new Map()
    function allow(path, write = false) {
      const info = inspect(root, path, write)
      if (info || !write) ensure(info && visible.has(path), 'UNSAFE_PATH')
      if (write && info) regularBytes(root, path, info)
      if (write && !info) {
        const check = spawnSync('git', [...gitOptions, 'check-ignore', '-q', '--', path],
          { ...options, stdio: 'ignore', timeout: 2000 })
        ensure(check.status === 1 && !check.error, 'UNSAFE_PATH')
      }
      // Also catch changes to individual execute bits across native edits.
      if (write && !modes.has(path)) modes.set(path, info ? info.mode & 0o111 : 0)
      return true
    }
    function record(path, value) {
      ensure(modes.has(path) && typeof value?.path === 'string' &&
        (value.path === join(root, path) || value.path === join(requestedRoot, path)) &&
        typeof value.after === 'string', 'WRITE_MISMATCH')
      writes.set(path, digest(value.after))
      visible.add(path)
    }
    function reconcile(after) {
      const before = new Map(snapshot.files.map(file => [file.path, file]))
      const now = new Map(after.files.map(file => [file.path, file]))
      for (const path of new Set([...before.keys(), ...now.keys()])) {
        if (before.get(path)?.digest === now.get(path)?.digest &&
            before.get(path)?.executable === now.get(path)?.executable) continue
        ensure(writes.has(path), 'WRITE_MISMATCH')
      }
      for (const [path, hash] of writes) {
        const info = inspect(root, path, true)
        // The stage snapshot predates the first write guard. A repair can
        // inherit candidate files. New files must be non-executable.
        const executable = before.get(path)?.executable ?? snapshot.tracked.get(path) ?? false
        ensure(info && modes.get(path) === (info.mode & 0o111) && executable === gitExecutable(info) &&
          hash === digest(regularBytes(root, path, info)), 'WRITE_MISMATCH')
        const candidate = now.get(path)
        if (candidate) ensure(candidate.digest === hash && candidate.executable === executable, 'WRITE_MISMATCH')
      }
    }
    function list({ filter = '', offset = 0 }) {
      const paths = []
      let skipped = 0
      for (const path of [...visible].filter(p => p.includes(filter)).sort()) {
        try { if (!inspect(root, path)) continue }
        catch { continue }
        if (skipped++ < offset) continue
        if (paths.length === 100) return { paths, next: offset + paths.length }
        paths.push(path)
      }
      return { paths, next: null }
    }
    async function diff({ path, offset = 0 }, signal) {
      abortIfNeeded(signal)
      const file = snapshot.files.find(f => f.path === path)
      ensure(file, 'UNSAFE_PATH')
      const info = inspect(root, path, true)
      const bytes = regularBytes(root, path, info)
      ensure(file.digest === digest(bytes) && file.executable === gitExecutable(info), 'DRIFT')
      let patch = patches.get(path)
      if (!patch) {
        const fresh = !snapshot.tracked.has(path)
        const input = fresh ? undefined : await baselineText(snapshot.baseline.head, path, signal)
        const args = ['diff', '--no-index', '--text', '--no-ext-diff', '--no-textconv',
          '--no-color', '--no-renames', '--', fresh ? '/dev/null' : '-', './' + path]
        const raw = await git(args, signal, { input, maxBuffer: limits.patchBytes })
        // Git calls stdin "-" and assigns it a synthetic mode. Keep the real
        // path and discard these misleading headers, retaining every hunk.
        const hunk = raw.indexOf('\n@@ ')
        ensure(hunk >= 0 || (fresh && !bytes.length && raw.includes('new file mode')), 'GIT_FAILURE')
        patch = 'diff --git a/' + path + ' b/' + path + '\n'
        if (fresh) patch += 'new file mode ' + (file.executable ? '100755' : '100644') + '\n'
        if (hunk >= 0) patch += '--- ' + (fresh ? '/dev/null' : 'a/' + path) + '\n+++ b/' + path + raw.slice(hunk)
        ensure(Buffer.byteLength(patch) <= limits.patchBytes, 'LIMIT')
        patches.set(path, patch)
      }
      ensure(Number.isSafeInteger(offset) && offset >= 0 && offset < patch.length && offset % limits.diffPage === 0)
      const end = offset + limits.diffPage
      // Keep a UTF-16 surrogate pair together even at a page boundary.
      const boundary = i => /[\udc00-\udfff]/u.test(patch[i]) ? i - 1 : i
      return { path, offset, text: patch.slice(boundary(offset), boundary(end)), next: end < patch.length ? end : null }
    }
    // Preflight the same restrictions as the write guard, without granting
    // any writer a receipt. Each build gets a fresh view and rechecks them.
    function canWrite(path) {
      try { return allow(path, true) }
      catch { return false }
    }
    return { allow, list, diff, record, reconcile, canWrite }
  }

  function start(snapshot) {
    ensure(snapshot.files.length === 0, 'DIRTY')
    return selectCommand(root, snapshot.tracked)
  }
  function requiresTestsFirst(snapshot) {
    if (!snapshot.tracked.has('AGENTS.md')) return false
    try {
      const instructions = decode(regularBytes(root, 'AGENTS.md'))
      return /^\s*(?:[-*+]\s+|#{1,6}\s+)?(?:\*\*)?(?:Tests first\b|测试先行|先写回归测试)/im.test(instructions)
    } catch (error) {
      // A non-text or linked instruction file cannot establish a root rule.
      if (!(error instanceof FactoryError && error.code === 'UNSAFE_PATH')) throw error
      return false
    }
  }
  return { root, assertRoot, snapshot, start, view, requiresTestsFirst }
}
