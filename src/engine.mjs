// Local, one coordinator per repository. Producers may enqueue during a run.
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import path from 'node:path'
import { workspaceProvider } from './adapters/workspace.mjs'
import { docPolicy } from './doc-policy.mjs'
import { checkDocChanges } from './doc-check.mjs'
import { ticketKind, inspectDelivery } from './productivity.mjs'

const now = () => new Date().toISOString()
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore','pipe','pipe'],
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no' },
})
const head = cwd => git(cwd, 'rev-parse', 'HEAD').trim()
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const validId = id => {
  if (typeof id !== 'string' || !/^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i.test(id)) throw Error('Invalid ticket id')
  return id
}
function dir(base, ...names) {
  for (const name of names) {
    base = path.join(base, name)
    try { fs.mkdirSync(base, {mode: 0o700}) } catch (e) { if (e.code !== 'EEXIST') throw e }
    if (!fs.lstatSync(base).isDirectory()) throw Error('Not a real directory: ' + base)
  }
  return base
}
const stateDir = root => dir(fs.realpathSync(root), '.factory', 'state')
const queue = root => dir(stateDir(root), 'queue')
const record = (root, id) => path.join(queue(root), validId(id) + '.json')
function save(root, item, create = false) {
  const file = record(root, item.id)
  item.updatedAt = now()
  const tmp = file + '.' + randomUUID()
  fs.writeFileSync(tmp, JSON.stringify(item, null, 2) + '\n', { flag:'wx', mode:0o600, flush:true })
  try {
    if (create) fs.linkSync(tmp, file) // publish a complete record without replacing an existing id
    else fs.renameSync(tmp, file)
  } finally { fs.rmSync(tmp, {force:true}) }
  return item
}

export function enqueue(root, {id, title, body = '', dependsOn = [], kind}) {
  validId(id)
  if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' ||
      !Array.isArray(dependsOn)) throw Error('Invalid ticket')
  // Edges point strictly backwards in creation order, so cycles are impossible.
  for (const dep of dependsOn) {
    if (dep === id || !fs.existsSync(record(root, dep)) || read(record(root, dep)).id !== dep)
      throw Error('Unknown dependency: ' + dep)
  }
  return save(root, {id,title,body,kind:ticketKind(kind),dependsOn:[...new Set(dependsOn)],createdAt:now(),state:'queued',attempt:0}, true)
}
export function status(root) {
  const q = queue(root)
  return fs.readdirSync(q).filter(f => f.endsWith('.json')).map(f => {
    const item = read(path.join(q, f))
    if (validId(item.id) + '.json' !== f) throw Error('Invalid queue record ' + f)
    item.kind = ticketKind(item.kind)
    return item
  }).sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

// Publish PID and nonce in one syscall. Only reclaim a dead coordinator.
function acquire(root, name) {
  const file = path.join(stateDir(root), name + '.lock')
  const token = process.pid + '-' + randomUUID()
  try { fs.symlinkSync(token, file) }
  catch (e) {
    if (e.code !== 'EEXIST') throw e
    const owner = fs.readlinkSync(file)
    if (!/^\d+-/.test(owner)) throw Error('Invalid lock ' + file)
    try { process.kill(Number(owner.split('-')[0]), 0) } catch (err) {
      if (err.code !== 'ESRCH') throw err
      const reclaim = file + '.reclaim-' + path.basename(owner)
      fs.symlinkSync(token, reclaim)
      try {
        if (fs.readlinkSync(file) !== owner) throw Error('Concurrent coordinator')
        fs.unlinkSync(file)
        fs.symlinkSync(token, file)
      } finally { fs.unlinkSync(reclaim) }
    }
    if (fs.readlinkSync(file) !== token) throw Error('Another coordinator is running')
  }
  return () => { if (fs.readlinkSync(file) === token) fs.unlinkSync(file) }
}

export function retry(root, id) {
  const release = acquire(root, 'retry-' + validId(id))
  try {
    const item = read(record(root,id))
    if (item.id !== id || !['failed','held'].includes(item.state)) throw Error('Only failed/held tickets may retry')
    const {title,body,dependsOn,createdAt,attempt} = item
    return save(root, {id,title,body,kind:ticketKind(item.kind),dependsOn,createdAt,attempt,state:'queued'})
  } finally { release() }
}

class Hold extends Error {}
function clean(cwd, expected) {
  if (head(cwd) !== expected || git(cwd,'status','--porcelain','--untracked-files=all'))
    throw new Hold('Unexpected edits or HEAD change in workspace')
}
function assertIdle(gitDir) {
  for (const marker of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer']) {
    if (fs.existsSync(path.join(gitDir,marker))) throw new Hold('Git operation in progress: ' + marker)
  }
}
function preflight(root, branch) {
  if (git(root,'branch','--show-current').trim() !== branch ||
      git(root,'status','--porcelain','--untracked-files=all','--','.',':(exclude).factory/state/**') ||
      git(root,'ls-files','.factory/state/'))
    throw new Hold('Expected clean checkout of ' + branch)
  assertIdle(git(root,'rev-parse','--absolute-git-dir').trim())
  return head(root)
}
function protectedPattern(pattern) {
  const value = pattern.replace(/^\.\//, '').replace(/^\//, '').replace(/\/+$/, '')
  const escaped = value.split(/(\*\*\/|\*\*|\*)/).map(part =>
    part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' :
      part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('')
  return new RegExp('^' + escaped + '(?:/|$)', 'i')
}
function gate(cwd, paths, refs, noChanges = 'No changes') {
  const rules = ['.factory','.gitmodules', ...paths].map(protectedPattern)
  const rows = git(cwd,'diff','--raw','--no-abbrev','--no-renames','-z',...refs,'--').split('\0')
  const changed = []
  if (!rows[0]) throw new Hold(noChanges)
  for (let i=0; i < rows.length - 1; i+=2) {
    const [,mode,previous,blob,code] = rows[i].split(' ')
    const file = rows[i+1]
    // No symlinks or gitlinks: inspecting a path must not follow a link outside the tree.
    if (!['A','M'].includes(code) || !['100644','100755'].includes(mode)) throw new Hold('Deletion or type change: ' + file)
    if (rules.some(re => re.test(file))) throw new Hold('Protected path: ' + file)
    if (blob !== previous) changed.push({file,blob,previous:code === 'M' ? previous : undefined})
  }
  return changed
}

// Check only committed Markdown. Changed regular files already have blob IDs
// from gate(); resolve unchanged counterparts in the inspected Git tree.
function checkDocuments(cwd, revision, policy, changed, kind) {
  const docs = new Map(changed.filter(({file}) => /\.md$/i.test(file)).map(row => [row.file,row]))
  if (!docs.size) return
  function text(blob) {
    if (!blob) return undefined
    if (Number(git(cwd, 'cat-file', '-s', blob)) > 1024 * 1024) return ''
    const content = git(cwd, 'cat-file', 'blob', blob)
    return content.includes('\0') ? '' : content
  }
  return checkDocChanges(cwd, policy, [...docs.keys()], {
    includePackageReadmes: kind === 'readme',
    readPrevious: file => text(docs.get(file)?.previous),
    read(file) {
      if (docs.has(file)) return text(docs.get(file).blob)
      const entry = git(cwd, 'ls-tree', '-z', revision, '--', ':(literal)' + file)
      if (!entry) return undefined
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry)
      if (!match || entry.slice(match[0].length) !== file + '\0') return ''
      return text(match[1])
    }
  })
}

// Limit ambient credentials in checks. This is NOT a sandbox: only run
// checks from trusted repositories, as they retain local filesystem access.
function checkEnvironment(names) {
  const keys = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'SystemRoot', 'USERPROFILE', 'PATHEXT', ...names]
  return Object.fromEntries(keys.filter(key => Object.hasOwn(process.env, key)).map(key => [key, process.env[key]]))
}

// No shell interpolation. Cap captured output and kill the process group on timeout.
function check(cwd, argv, timeout, signal, env) {
  return new Promise((resolve,reject) => {
    signal?.throwIfAborted()
    const child = spawn(argv[0], argv.slice(1), {cwd, env, detached:process.platform !== 'win32', stdio:['ignore','pipe','pipe']})
    let output = '', timedOut = false
    const abort = () => {
      timedOut = true
      if (!child.pid) return
      try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid,'SIGKILL') }
      catch (e) { if (e.code !== 'ESRCH') child.kill('SIGKILL') }
    }
    const timer = setTimeout(abort, timeout)
    signal?.addEventListener('abort', abort, {once:true})
    for (const stream of [child.stdout,child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', chunk => { output = (output + chunk).slice(-65536) })
    }
    child.on('error', reject)
    child.on('close', (code,sig) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve({ok: code === 0 && !timedOut, code, signal:sig, timedOut, output})
    })
  })
}

// The provider owns creation and disposal. Verify its result independently
// before any work or release, including concurrent leases from other tickets.
function workspacePool(root, baseBranch, provider) {
  const active = new Map()
  function identity(cwd) {
    const paths = git(cwd,'rev-parse','--path-format=absolute','--show-toplevel',
      '--git-common-dir','--absolute-git-dir').trimEnd().split('\n')
    if (paths.length !== 3) throw new Hold('Invalid workspace Git metadata')
    const [top,common,gitDir] = paths.map(file => fs.realpathSync(file))
    return {top, common, gitDir}
  }
  const repo = identity(root)
  return async request => {
    const { purpose, ref, out } = request
    let handle, cwd, branch, gitDir
    function audit(state, error) {
      const {provider,worktreeId} = handle ?? {}
      fs.appendFileSync(path.join(out,'workspaces.jsonl'), JSON.stringify({
        at:now(), purpose, ref, state, cwd, branch, provider, worktreeId,
        error: error && String(error.message ?? error).slice(-4096)
      }) + '\n', {mode:0o600})
    }
    function verify(expected) {
      const current = identity(cwd)
      if (current.top !== cwd || cwd === root || current.common !== repo.common ||
          current.gitDir === repo.gitDir || (gitDir && current.gitDir !== gitDir) ||
          fs.realpathSync(handle.cwd) !== cwd || handle.branch !== branch ||
          branch === baseBranch || git(cwd,'branch','--show-current').trim() !== branch) {
        throw new Hold('Invalid workspace identity or branch')
      }
      assertIdle(current.gitDir)
      clean(cwd,expected)
      return current.gitDir
    }
    try {
      handle = await provider.acquire(request)
      if (!path.isAbsolute(handle?.cwd ?? '') || typeof handle.branch !== 'string')
        throw new Hold('Invalid workspace allocation')
      cwd = fs.realpathSync(handle.cwd)
      branch = handle.branch
      gitDir = verify(ref)
      for (const [other,lease] of active) {
        if (gitDir === other || cwd === lease.cwd || (branch && branch === lease.branch)) {
          throw new Hold('Workspace already allocated')
        }
      }
      active.set(gitDir,{cwd,branch})
      audit('acquired')
    } catch (error) {
      audit(handle ? 'rejected' : 'acquire-failed',error)
      throw error
    }
    return {
      cwd, branch,
      retain: () => audit('retained'),
      async release(expected) {
        try { verify(expected) }
        catch (error) { audit('retained',error); return }
        try { await provider.release(handle) }
        catch (error) { audit('release-failed',error); return }
        active.delete(gitDir)
        audit('released')
      }
    }
  }
}

async function processTicket(root, config, invoke, item, serialize, signal, allocate) {
  const {baseBranch, maxRepairs = 1} = config
  const protectedPaths = config.protectedPaths ?? []
  item.attempt++
  item.state = 'running'
  const out = dir(stateDir(root), 'runs', item.id, String(item.attempt))
  const event = (stage, data = {}) => {
    item.stage = stage
    fs.appendFileSync(path.join(out,'events.jsonl'), JSON.stringify({at:now(),stage,...data}) + '\n')
    save(root,item)
  }
  const {id,title,body,kind,dependsOn,attempt} = item
  const request = (purpose,ref) => allocate({purpose,ref,id,attempt,out})
  let work
  let spec = '', feedback = '', checks = '', diff = '', round = 0
  async function stage(role,{cwd,branch}) {
    signal?.throwIfAborted()
    event(role, {round})
    const before = head(cwd)
    const recordDispatch = receipt => fs.appendFileSync(path.join(out,'room.jsonl'),
      JSON.stringify({ at:now(), ...receipt }) + '\n', {mode:0o600})
    const result = await invoke({role,cwd,attempt,recordDispatch,ticket:{id,title,body,kind,dependsOn:[...dependsOn]},spec,
      feedback: role === 'repair' || role === 'approve' ? feedback : '',
      base:item.base,head:before,diff,checks,round,signal})
    if (typeof result?.text !== 'string' || !result.text.trim()) throw Error('Empty ' + role + ' result')
    fs.writeFileSync(path.join(out, round + '-' + role + '.json'), JSON.stringify({head:before,text:result.text,verdict:result.verdict},null,2))
    signal?.throwIfAborted()
    if (head(cwd) !== before || git(cwd,'branch','--show-current').trim() !== branch)
      throw new Hold('Worker changed Git history')
    if (role !== 'build' && role !== 'repair') clean(cwd,before)
    return result
  }
  async function test({cwd,branch},phase,changed) {
    event(phase, {round})
    const before = head(cwd)
    // Read only regular Git blobs from the checked diff. Never follow a worktree path.
    const delivery = kind === 'software' ? undefined : inspectDelivery(kind, changed, blob =>
      Number(git(cwd,'cat-file','-s',blob)) <= 1024 * 1024 ? git(cwd,'cat-file','blob',blob) : '')
    const docs = checkDocuments(cwd, before, config.docs, changed, kind)
    const failure = delivery && !delivery.ok ? delivery.requirement
      : docs && !docs.ok ? '文档配对检查失败，见 docs.issues' : undefined
    const result = failure
      ? {ok:false, skipped:true, output:failure}
      : await check(cwd,config.check,config.checkTimeoutMs ?? 300000,signal,checkEnvironment(config.checkEnv ?? []))
    checks = JSON.stringify({head:before,argv:config.check,delivery,docs,...result})
    fs.writeFileSync(path.join(out,round + '-' + phase + '.json'), checks)
    signal?.throwIfAborted()
    clean(cwd,before)
    if (git(cwd,'branch','--show-current').trim() !== branch) throw new Hold('Worker changed Git history')
    return result.ok
  }
  try {
    event('start')
    // A late arrival must snapshot the base after any in-flight integration.
    item.base = await serialize(() => {
      signal?.throwIfAborted()
      return preflight(root,baseBranch)
    })
    signal?.throwIfAborted()
    work = await request('work',item.base)
    item.branch = work.branch
    spec = (await stage('spec',work)).text
    for (;;) {
      await stage(round ? 'repair':'build', work)
      git(work.cwd,'add','-A')
      // A failed candidate already differs from the base. Check repair
      // progress separately, then validate the full proposed delivery.
      if (round && !git(work.cwd,'diff','--cached','--name-only','-z','HEAD','--')) {
        throw new Hold('NO_CHANGES: repair 未改变上一轮候选，请核对检查或评审反馈并在指定工作树中落实修复。')
      }
      gate(work.cwd,protectedPaths,['--cached',item.base],round
        ? 'NO_CHANGES: repair 将全部候选变更还原至基线，请核对交付范围并保留必要改动。'
        : 'NO_CHANGES: build 未产生可提交的变更，请核对工作树、目标文件及忽略规则。')
      git(work.cwd,'commit','--no-gpg-sign','-m', 'factory(' + id + '): ' + (round ? 'repair ' + round : 'build'))
      item.head = head(work.cwd)
      clean(work.cwd,item.head)
      const changed = gate(work.cwd,protectedPaths,[item.base,item.head])
      diff = git(work.cwd,'diff','--stat',item.base,item.head)
      const inspection = await request('inspection-' + round,item.head)
      try {
        if (await test(inspection,'check',changed)) {
          const review = await stage('review',inspection)
          if (review.verdict === 'PASS') {
            feedback = review.text
            const approval = await stage('approve',inspection)
            if (approval.verdict !== 'MERGE') throw new Hold('Approval withheld: see ' + round + '-approve.json')
            break
          }
          if (review.verdict !== 'FAIL') throw new Hold('Missing or invalid review verdict')
          feedback = review.text
        } else feedback = 'Check failed: ' + checks
        if (round >= maxRepairs) throw new Hold('Repair budget exhausted: see ' + round + '-' + item.stage + '.json')
        round++
      } finally { await inspection.release(item.head) }
    }
    await serialize(async () => {
      signal?.throwIfAborted()
      const latest = preflight(root,baseBranch)
      try { git(root,'merge-base','--is-ancestor',item.base,latest) }
      catch { throw new Hold('Base moved during integration: history rewritten') }
      const staging = await request('integration',latest)
      let target = latest
      try {
        event('integrate',{latest})
        try { git(staging.cwd,'merge','--no-gpg-sign','--no-ff','--no-edit',item.head) }
        catch (err) {
          if (git(staging.cwd,'ls-files','--unmerged')) throw new Hold('Integration conflict: see workspaces.jsonl')
          throw err
        }
        target = head(staging.cwd)
        const changed = gate(staging.cwd,protectedPaths,[latest,target])
        if (!await test(staging,'integration-check',changed)) throw new Hold('Integration check failed')
        if (preflight(root,baseBranch) !== latest) throw new Hold('Base moved during integration')
        signal?.throwIfAborted()
        item.target = target
        event('fast-forward',{target})
        git(root,'merge','--ff-only','--no-overwrite-ignore',target)
        item.state = 'merged'
        event('merged',{target})
      } finally { await staging.release(target) }
    })
    await work.release(item.head)
  } catch (err) {
    // If recording success failed after fast-forward, keep the durable checkpoint
    // in 'running'. The next coordinator reconciles it against Git before retry.
    if (item.state === 'merged') throw err
    work?.retain()
    item.state = err instanceof Hold ? 'held' : 'failed'
    if (err instanceof Hold) {
      item.error = err.message
    } else {
      // Provider and subprocess exceptions may include private diagnostics.
      fs.writeFileSync(path.join(out,'error.json'), JSON.stringify({
        stage:item.stage, round, message:String(err?.message ?? err).slice(-4096)
      }), {mode:0o600})
      item.error = item.stage + ' 执行失败，详情见 error.json'
    }
    event(item.state,{error:item.error})
  }
}

export async function run(root, config, invoke, {watch=false,signal,workspaces=workspaceProvider(root,config)}={}) {
  root = fs.realpathSync(root)
  config = {...config, docs:docPolicy(config)}
  const {baseBranch,concurrency=2,maxRepairs=1,check:argv,pollMs=1000,checkTimeoutMs=300000} = config
  if (fs.realpathSync(git(root,'rev-parse','--show-toplevel').trim()) !== root) throw Error('Expected repository root')
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64 ||
      !Number.isInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > 50 ||
      [pollMs,checkTimeoutMs].some(ms=>!Number.isInteger(ms) || ms < 1 || ms > 2_147_483_647) ||
      !Array.isArray(config.checkEnv ?? []) || (config.checkEnv ?? []).some(name =>
        typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) ||
      !Array.isArray(config.protectedPaths ?? []) || (config.protectedPaths ?? []).some(p=>typeof p !== 'string' || !p.trim()) ||
      typeof baseBranch !== 'string' || !baseBranch || !Array.isArray(argv) || !argv[0] ||
      argv.some(x=>typeof x !== 'string') || typeof invoke !== 'function') throw Error('Invalid engine config')
  if (typeof workspaces?.acquire !== 'function' || typeof workspaces?.release !== 'function')
    throw Error('Invalid workspace provider')
  const allocate = workspacePool(root,baseBranch,workspaces)
  const release = acquire(root,'coordinator')
  const active = new Set()
  let tail = Promise.resolve()
  let wake, fatal
  function finished(job, error) {
    active.delete(job)
    if (error) fatal = error
    wake?.()
  }
  // Subscribe to each job only once, even if the queue is polled thousands of times.
  function waitForWork() {
    return new Promise(resolve => {
      let timer
      wake = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort',wake)
        wake = undefined
        resolve()
      }
      if (signal?.aborted) return wake()
      signal?.addEventListener('abort',wake,{once:true})
      if (watch && active.size < concurrency) timer = setTimeout(wake,pollMs)
    })
  }
  function serialize(fn) {
    const next = tail.then(fn)
    tail = next.catch(() => {})
    return next
  }
  try {
    for (const item of status(root).filter(t => t.state === 'running')) {
      // Crash between updating Git and recording success must not replay a merged ticket.
      let merged = false
      if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(item.target)) {
        try { git(root,'merge-base','--is-ancestor',item.target,'refs/heads/' + baseBranch); merged = true }
        catch { /* require explicit retry */ }
      }
      item.state = item.stage = merged ? 'merged' : 'failed'
      if (!merged) item.error = 'Coordinator interrupted. Inspect previous attempt before retry.'
      save(root,item)
    }
    while (!signal?.aborted && !fatal) {
      const items = status(root)
      const done = new Set(items.filter(t=>t.state === 'merged').map(t=>t.id))
      for (const item of items) {
        if (active.size >= concurrency || signal?.aborted) break
        if (item.state !== 'queued' || !item.dependsOn.every(id=>done.has(id))) continue
        const job = processTicket(root,config,invoke,item,serialize,signal,allocate)
        active.add(job)
        job.then(() => finished(job), err => finished(job,err))
      }
      if (!active.size && !watch) break
      await waitForWork()
    }
    await Promise.all(active)
    if (fatal) throw fatal
    return status(root)
  } finally { await Promise.allSettled(active); release() }
}
