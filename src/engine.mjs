import {storage,withWriter,readTickets,saveTicket,getTicket,validId} from './storage.mjs'
// Local, one coordinator per repository. Producers may enqueue during a run.
import { spawn, execFileSync } from 'node:child_process'
import {userInfo} from 'node:os'
import {mergePolicy, assessMerge} from './merge-policy.mjs'
import {approvalAdvice, approvalPolicy, isSafeApprovalModel, withoutApprovalKeys} from './approval.mjs'
import {createHash, randomUUID} from 'node:crypto'
import * as fs from 'node:fs'
import path from 'node:path'
import { workspaceProvider } from './adapters/workspace.mjs'
import { docPolicy } from './doc-policy.mjs'
import { checkGovernance } from './docs-governance.mjs'
import { checkDocChanges } from './doc-check.mjs'
import { ensureIssue, issuePolicy, assertPublicText } from './issues.mjs'
import { requirementType, planningEntry, planningRole, validatePlan, planGate, validateEvidence, planBaseline, acceptedIds, SPEC_VERSION } from './spec-schema.mjs'
import { answer, planSpec, SpecBlocked } from './planning.mjs'
import { ticketKind, inspectDelivery } from './productivity.mjs'
import { parseIssueBody } from './backlog.mjs'

const now = () => new Date().toISOString()
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore','pipe','pipe'],
  env: { ...withoutApprovalKeys(process.env), GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no' },
})
const head = cwd => git(cwd, 'rev-parse', 'HEAD').trim()
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
function dir(base, ...names) {
  for (const name of names) {
    base = path.join(base, name)
    try { fs.mkdirSync(base, {mode: 0o700}) } catch (e) { if (e.code !== 'EEXIST') throw e }
    if (!fs.lstatSync(base).isDirectory()) throw Error('Not a real directory: ' + base)
  }
  return base
}
const stateDir = root => storage(root,{create:true}).dir
const ticket = (root,id) => getTicket(storage(root),id)
function known(root,id) {
  try { return ticket(root,id).id === id }
  catch (e) { if (e.code === 'ENOENT') return false; throw e }
}
function save(root, item, create = false, event) {
  item.updatedAt = now()
  return saveTicket(storage(root,{create:true}),item,create,event ?? {at:item.updatedAt,stage:item.state})
}

export function enqueue(root, {id, title, body = '', dependsOn = [], kind, type, entry, needsHuman = false, origin}) {
  validId(id)
  if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' ||
      typeof needsHuman !== 'boolean' || !Array.isArray(dependsOn)) throw Error('Invalid ticket')
  // Edges point strictly backwards in creation order, so cycles are impossible.
  for (const dep of dependsOn) {
    if (dep === id || !known(root, dep))
      throw Error('Unknown dependency: ' + dep)
  }
  type = requirementType(type,kind)
  return save(root, {id,title,body,needsHuman,kind:ticketKind(kind),type,entry:planningEntry(type,entry),
    ...(origin && {origin}),dependsOn:[...new Set(dependsOn)],createdAt:now(),state:'queued',attempt:0}, true)
}
export function status(root) {
  return readTickets(storage(root)).map(item => {
    item.kind = ticketKind(item.kind)
    item.type = requirementType(item.type,item.kind)
    item.entry = planningEntry(item.type,item.entry)
    return item
  }).sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

// Publish PID and nonce in one syscall. Only reclaim a dead coordinator.
export function acquire(root, name) {
  const store = storage(root,{create:true})
  return withWriter(store,()=>claim(path.join(store.dir,name+'.lock')))
}
function claim(file) {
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
    const item = ticket(root,id)
    if (item.external || item.id !== id || !['failed','held'].includes(item.state)) throw Error('Only failed/held tickets may retry')
    const {title,body,dependsOn,createdAt,attempt,needsHuman} = item
    return save(root, {id,title,body,needsHuman,kind:ticketKind(item.kind),type:requirementType(item.type,item.kind),
      entry:item.entry,planning:item.planning,issue:item.issue,origin:item.origin,dependsOn,createdAt,attempt,state:'queued'})
  } finally { release() }
}

export function answerSpec(root,id,questionId,value) {
  return answerBatch(root,id,[{questionId,value}],true)
}

// All answers for one message commit together under the same lock as CLI
// answers. A stale member invalidates the batch before anything is saved.
export function answerBatch(root,id,batch,sequential=false) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) throw Error('工人不能代答澄清问题')
  const release = acquire(root,'retry-' + validId(id))
  try {
    const item = ticket(root,id)
    if (item.id !== id || item.state !== 'needs-clarification') throw Error('工单未等待澄清')
    if (!Array.isArray(batch) || batch.length < 1 || batch.length > 5) throw Error('Invalid answer batch')
    const plan=item.planning
    if (!sequential) {
      const offset=plan.answers.filter(a=>a.round===plan.pending.round).length
      const active=[plan.pending,...(plan.remaining ?? [])].map((q,i)=>({...q,position:q.position ?? offset+i+1}))
      const order=batch.map(a=>a.questionId)
      const selected=order.map(key=>active.find(q=>q.questionId===key))
      if (selected.some(q=>!q) || new Set(order).size!==order.length) throw Error('请重新核对当前问题')
      plan.pending=selected[0]
      plan.remaining=[...selected.slice(1),...active.filter(q=>!order.includes(q.questionId))]
    }
    for (const {questionId,value} of batch) answer(plan,questionId,value)
    const {questionId} = batch.at(-1)
    if (item.planning.pending) return transition(root,item,item.state,{questionId:item.planning.pending.questionId})
    item.state = 'queued'
    return transition(root,item,'queued',{questionId})
  } finally { release() }
}

class Hold extends Error {}
const oid = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
const digest = text => createHash('sha256').update(text).digest('hex')
export function deliveryPolicy(config = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('Invalid configuration')
  if (!Object.hasOwn(config,'delivery')) return {mode:'local'}
  const d = config.delivery
  if (!d || typeof d !== 'object' || Array.isArray(d) ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(d)) ||
      !Object.hasOwn(d,'mode') || Object.keys(d).some(k=>!['mode','autoMerge'].includes(k)) ||
      (Object.hasOwn(d,'autoMerge') && (d.mode !== 'pull-request' || typeof d.autoMerge !== 'boolean')) ||
      !['local','pull-request'].includes(d.mode)) throw Error('Invalid delivery.mode')
  return Object.hasOwn(d,'autoMerge') && d.autoMerge ? {mode:d.mode,autoMerge:true} : {mode:d.mode}
}
const signature = config => digest(JSON.stringify([
  config.baseBranch, mergePolicy(config), deliveryPolicy(config), docPolicy(config), config.protectedPaths ?? [],
  config.check, config.checkEnv ?? [], config.checkTimeoutMs ?? 300000
]))
// Keep existing PR and human-approval evidence valid across upgrades.
const runSignature = config => JSON.stringify([signature(config), issuePolicy(config), config.pipelines, config.maxSpecRepairs ?? 2])

function evidenceDir(root, item) {
  if (!Number.isSafeInteger(item.attempt) || item.attempt < 1) throw new Hold('Invalid attempt')
  return dir(stateDir(root), 'runs', validId(item.id), String(item.attempt))
}

function transition(root, item, stage, data = {}) {
  item.stage = stage
  const out = evidenceDir(root, item)
  const event = {at:now(),stage,...data}
  fs.appendFileSync(path.join(out,'events.jsonl'), JSON.stringify(event) + '\n')
  return save(root,item,false,event)
}

// Decisions apply to a specific checked candidate and never authorize moving
// a branch reference instead. The snapshot is private evidence, not a token.
const prRef = item => 'refs/factory/pr/' + validId(item.id) + '/' + item.attempt + '/'
function validateSnapshot(root, item) {
  const out = evidenceDir(root,item)
  const bytes = fs.readFileSync(path.join(out,'policy.json'))
  if (digest(bytes) !== item.merge?.snapshot) throw new Hold('Policy evidence changed')
  const candidate = JSON.parse(bytes)
  const {id,head,base,attempt,kind,branch,needsHuman} = item
  const {round} = candidate
  if (!oid(head) || !oid(base) || !Number.isSafeInteger(round) || round < 0 ||
      candidate.id !== id || candidate.attempt !== attempt || candidate.kind !== kind ||
      candidate.head !== head || candidate.base !== base || candidate.branch !== branch ||
      candidate.requested !== !!needsHuman || !branch ||
      git(root,'rev-parse','--verify',item.prBase || item.state==='candidate' ? prRef(item)+'head' : 'refs/heads/'+branch).trim() !== head ||
      digest(fs.readFileSync(path.join(out,round+'-check.json'))) !== candidate.check ||
      digest(fs.readFileSync(path.join(out,round+'-review.json'))) !== candidate.review)
    throw new Hold('Candidate or evidence changed')
  return candidate
}

// Trusted local API, not an identity boundary. The operator CLI requires a TTY.
export function decide(root, id, action, {head,reason,attempt,config} = {}) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env)
    throw Error('Factory workers cannot decide tickets')
  if (action === 'approve' && (!config || !Number.isSafeInteger(attempt)))
    throw Error('Approval requires the expected attempt and current configuration')
  if (!['approve','reject'].includes(action) || !oid(head) ||
      typeof reason !== 'string' || !reason.trim() || reason.length > 2000 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(reason))
    throw Error('Expected approve/reject, full candidate head and a reason')
  const release = acquire(root,'decision-'+validId(id))
  try {
    const item = ticket(root,id)
    if (item.id !== id || item.state !== 'needs-human' || item.head !== head ||
        (attempt !== undefined && attempt !== item.attempt) || item.merge?.decision)
      throw Error('Decision requires the current needs-human ticket, attempt and head')
    // Rejecting can safely retire a stale candidate even when evidence is missing.
    if (action === 'approve') {
      const candidate = validateSnapshot(root,item)
      if (!candidate.needsHuman) throw Error('Unexpected human decision')
      if (candidate.config !== signature(config)) throw Error('Merge policy or checks changed')
    }
    const receipt = path.join(evidenceDir(root,item),'human.json')
    const actor = userInfo().username
    const intent = {action,head,attempt:item.attempt,reason:reason.trim(),actor}
    // A crash after publishing the private receipt can only resume that exact decision.
    if (!fs.existsSync(receipt)) fs.writeFileSync(receipt,JSON.stringify({...intent,at:now()}),
      {flag:'wx',mode:0o600,flush:true})
    const decision = read(receipt)
    if (!decision.at || Object.entries(intent).some(([key,value]) => decision[key] !== value))
      throw Error('Another decision has already been recorded')
    item.merge.decision = decision
    if (action === 'approve') item.merge.queuedAt = decision.at
    item.state = action === 'approve' ? 'merge-queued' : 'rejected'
    return transition(root,item,item.state,{action,head,attempt:item.attempt})
  } finally { release() }
}

// --no-renames and -z make paths unambiguous even when names contain tabs.
// A binary or unreadable count must not be misclassified as zero lines.
function assess(root, config, item, base, head) {
  const rows = git(root,'diff','--numstat','--no-renames','--no-ext-diff','--no-textconv','-z',base,head,'--')
  const files = []
  let lines = 0
  for (const row of rows.split('\0')) {
    if (!row) continue
    const match = /^([^\t]+)\t([^\t]+)\t(.+)$/s.exec(row)
    if (!match) throw new Hold('Invalid change statistics')
    files.push(match[3])
    lines += Number(match[1]) + Number(match[2])
  }
  if (!files.length) throw new Hold('No changes')
  const stats = {files,lines:Number.isSafeInteger(lines) ? lines : null,needsHuman:!!item.needsHuman}
  const policy = mergePolicy(config)
  const result = assessMerge(policy,stats)
  // The same risk indicators apply even when the project routes every ticket
  // to a human or only routes explicit requests. Keep admission reasons intact.
  const indicators = result.mode === 'risk-based' ? result.reasons :
    assessMerge({...policy,mode:'risk-based'},stats).reasons
  return {...result,lines:stats.lines,files:files.length,
    highRiskPath:indicators.includes('human-path'),largeChange:indicators.includes('diff-limit')}
}

function cachedAdvice(file,identity) {
  const stat = fs.lstatSync(file,{throwIfNoEntry:false})
  if (!stat?.isFile() || stat.size > 128 * 1024) return
  let cached
  try { cached = read(file) } catch { return }
  if (cached?.status === 'ok' && Object.entries(identity).every(([key,value]) => cached[key] === value) &&
      isSafeApprovalModel(cached.model) && typeof cached.at === 'string' &&
      Number.isFinite(Date.parse(cached.at)) && new Date(cached.at).toISOString() === cached.at &&
      Number.isFinite(cached.probability) && cached.probability >= 0 && cached.probability <= 1)
    return {...identity,status:'ok',at:cached.at,model:cached.model,probability:cached.probability}
}

function saveAdvice(file,result) {
  const tmp = file + '.' + randomUUID()
  fs.writeFileSync(tmp,JSON.stringify(result,null,2),{flag:'wx',mode:0o600,flush:true})
  try { fs.renameSync(tmp,file) } finally { fs.rmSync(tmp,{force:true}) }
}

// Advice is an independent receipt, never an input to admission or a human
// decision. Only derived counts and fixed risk flags may leave this machine.
async function collectAdvice(root, item, policy, risk, verify) {
  const out = evidenceDir(root,item)
  const file = path.join(out,'approval-advice.json')
  const identity = {id:item.id,attempt:item.attempt,head:item.head,snapshot:item.merge.snapshot,
    provider:policy.provider,requestedModel:policy.model}
  const current = cachedAdvice(file,identity)
  if (current) return current
  // Keep successful results across provider/model switches. The dashboard
  // always reads the active receipt, never a different provider's cache.
  const cache = path.join(out,'approval-cache-' + digest(JSON.stringify(identity)) + '.json')
  const previous = cachedAdvice(cache,identity) ??
    (policy.provider === 'systemOne' && cachedAdvice(path.join(out,'system-one.json'),identity))
  if (previous) {
    verify()
    saveAdvice(file,previous)
    return previous
  }
  const summary = {
    lines:risk.lines,files:risk.files,binary:risk.lines === null,
    highRiskPath:risk.highRiskPath,largeChange:risk.largeChange,
    explicitHuman:!!item.needsHuman,checksPassed:true,manualMode:risk.mode === 'manual'
  }
  let result
  try {
    const {model,probability} = await approvalAdvice(policy,summary)
    result = {...identity,at:now(),status:'ok',model,probability}
  } catch {
    // Provider errors may contain credentials, payloads or untrusted text.
    result = {...identity,at:now(),status:'unavailable'}
  }
  verify()
  saveAdvice(file,result)
  if (result.status === 'ok') saveAdvice(cache,result)
  return result
}

export async function advise(root,config,id) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env)
    throw Error('Factory workers cannot request approval advice')
  const policy = approvalPolicy(config)
  if (!policy) throw Error('请先配置 approval.provider 和 approval.model')
  // Never hold the human decision lock during a network operation.
  const release = acquire(root,'advice-'+validId(id))
  try {
    const current = () => ticket(root,id)
    const item = current()
    if (item.id !== id || item.state !== 'needs-human' || item.merge?.decision)
      throw Error('Approval advice requires a needs-human ticket')
    const candidate = validateSnapshot(root,item)
    if (!candidate.needsHuman || candidate.config !== signature(config))
      throw Error('Merge policy or checks changed')
    const risk = assess(root,{merge:mergePolicy(config)},item,item.base,item.head)
    if (!risk.needsHuman || JSON.stringify(risk.reasons) !== JSON.stringify(candidate.reasons))
      throw Error('Candidate risk assessment changed')
    return await collectAdvice(root,item,policy,risk,()=>{
      if (JSON.stringify(current()) !== JSON.stringify(item)) throw Error('Ticket changed during evaluation')
      validateSnapshot(root,item)
    })
  } finally { release() }
}

export function clean(cwd, expected) {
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
  const value = pattern.normalize('NFC').replace(/^\.\//, '').replace(/^\//, '').replace(/\/+$/, '')
  const escaped = value.split(/(\*\*\/|\*\*|\*)/).map(part =>
    part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' :
      part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('')
  return new RegExp('^' + escaped + '(?:/|$)', 'iu')
}
export function gate(cwd, paths, refs, noChanges = 'No changes') {
  const rules = ['.factory','.gitmodules', ...paths].map(protectedPattern)
  const rows = git(cwd,'diff','--raw','--no-abbrev','--no-renames','-z',...refs,'--').split('\0')
  const changed = []
  if (!rows[0]) throw new Hold(noChanges)
  for (let i=0; i < rows.length - 1; i+=2) {
    const [,mode,previous,blob,code] = rows[i].split(' ')
    const file = rows[i+1]
    // No symlinks or gitlinks: inspecting a path must not follow a link outside the tree.
    if (!['A','M'].includes(code) || !['100644','100755'].includes(mode)) throw new Hold('Deletion or type change: ' + file)
    if (rules.some(re => re.test(file.normalize('NFC')))) throw new Hold('Protected path: ' + file)
    if (blob !== previous) changed.push({file,blob,previous:code === 'M' ? previous : undefined})
  }
  return changed
}

// Check only committed Markdown. Changed regular files already have blob IDs
// from gate(); resolve unchanged counterparts in the inspected Git tree.
export function checkDocuments(cwd, revision, policy, changed, kind) {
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
export function checkEnvironment(names) {
  const keys = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'SystemRoot', 'USERPROFILE', 'PATHEXT', ...names]
  const env = withoutApprovalKeys(process.env)
  return {...Object.fromEntries(keys.filter(key => Object.hasOwn(env, key)).map(key => [key, env[key]])),FACTORY_WORKER:'1'}
}

// No shell interpolation. Cap captured output and kill the process group on timeout.
export function check(cwd, argv, timeout, signal, env) {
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
      async release(expected,pinned) {
        try { verify(expected) }
        catch (error) { audit('retained',error); return }
        try { await provider.release(handle,pinned) }
        catch (error) { audit('release-failed',error); return }
        active.delete(gitDir)
        audit('released')
      }
    }
  }
}

function admission(root,item,policyKey) {
  const candidate = validateSnapshot(root,item)
  const decision = item.merge.decision
  if (candidate.config !== policyKey) throw new Hold('Merge policy or checks changed')
  if (candidate.needsHuman && (decision?.action !== 'approve' || decision.head !== item.head ||
      decision.attempt !== item.attempt || !decision.reason || !decision.at || !decision.actor ||
      JSON.stringify(read(path.join(evidenceDir(root,item),'human.json'))) !== JSON.stringify(decision)))
    throw new Hold('Human approval required for this candidate')
  return candidate
}

function receipt(value,...keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key))
}
function validPR(pr) {
  return receipt(pr,'number','url') && Number.isSafeInteger(pr.number) && pr.number > 0 && typeof pr.url === 'string' &&
    /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(pr.url) && pr.url.endsWith('/'+pr.number)
}

// Only the explicit operator command can publish. Neither an agent verdict
// nor successful local tests are evidence that GitHub merged a pull request.
export function deliver(root,config,id,action,driver) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env)
    throw Error('Factory workers cannot deliver tickets')
  if (deliveryPolicy(config).mode !== 'pull-request' || !['open','sync','auto-merge'].includes(action) || typeof driver !== 'function')
    throw Error('Expected open/sync and delivery.mode pull-request')
  const release = acquire(root,'delivery-'+validId(id))
  try {
    const item = ticket(root,id)
    const opening = action === 'open'
    if (item.id !== id || item.state !== (opening ? 'pr-ready' : 'pr-open') ||
        (opening ? item.pr !== undefined : !validPR(item.pr))) throw Error('Unexpected pull request state')
    const {baseBranch} = config
    const candidate = admission(root,item,signature(config))
    if (git(root,'show','-s','--format=%P',item.head).trim() !== item.base)
      throw new Hold('PR candidate must have only its original base as parent')
    const evidence = fs.readFileSync(path.join(evidenceDir(root,item),candidate.round+'-integration-check.json'))
    if (!oid(item.prBase) || !oid(item.prTested) || digest(evidence) !== item.prCheck ||
        git(root,'rev-parse','--verify',prRef(item)+'integration/'+item.prTested).trim() !== item.prTested ||
        git(root,'show','-s','--format=%P',item.prTested).trim() !== item.prBase+' '+item.head)
      throw new Hold('Integration evidence changed')
    const latest = preflight(root,baseBranch)
    if (action === 'auto-merge') {
      // Revalidate admission under the delivery lock. Remote success alone
      // never releases dependent tickets. Only sync can issue that receipt.
      if (!deliveryPolicy(config).autoMerge || candidate.needsHuman !== false ||
          item.merge.decision || latest !== item.prBase || item.autoMerge === 'merged')
        return item
      const risk = assess(root,config,item,item.base,item.head)
      if (risk.needsHuman || risk.mode !== candidate.mode) return item
      const result = driver({action,item:structuredClone(item),baseBranch,cwd:root})
      if (!receipt(result,'status') || !['merged','waiting','blocked','unavailable'].includes(result.status))
        throw new Hold('Invalid auto-merge result')
      if (item.autoMerge !== result.status) {
        item.autoMerge = result.status
        return transition(root,item,'pr-open',{autoMerge:result.status})
      }
      return item
    }
    if (opening && latest !== item.prBase) {
      git(root,'merge-base','--is-ancestor',item.prBase,latest)
      item.merge.queuedAt = now()
      item.state = 'merge-queued'
      return transition(root,item,item.state,{latest,reason:'Recheck new base before opening PR'})
    }
    const result = driver({action,item:structuredClone(item),baseBranch,cwd:root})
    if (opening) {
      if (!validPR(result)) throw Error('Invalid pull request receipt')
      item.pr = {number:result.number,url:result.url}
      item.state = 'pr-open'
    } else if (receipt(result,'closed') && result.closed === true) {
      item.state = 'rejected'
    } else {
      const sha = result?.mergeCommit
      if (!receipt(result,'mergeCommit') || !oid(sha) || sha === item.prBase)
        throw Error('Invalid pull request merge receipt')
      try {
        git(root,'merge-base','--is-ancestor',item.prBase,sha)
        git(root,'merge-base','--is-ancestor',sha,preflight(root,baseBranch))
      } catch { throw new Hold('Update the local base branch to include the verified PR merge first') }
      item.target = sha
      item.state = 'merged'
    }
    return transition(root,item,item.state,{pr:item.pr,target:item.target})
  } finally { release() }
}

async function inspectTree(cwd,config,{before,kind,changed,base,signal}) {
  // Read only regular Git blobs from the checked diff. Never follow a worktree path.
  const delivery = kind === 'software' ? undefined : inspectDelivery(kind, changed, blob =>
    Number(git(cwd,'cat-file','-s',blob)) <= 1024 * 1024 ? git(cwd,'cat-file','blob',blob) : '')
  let docs = checkDocuments(cwd, before, config.docs, changed, kind)
  if (docs?.ok || (!docs && changed.some(({file}) => /^([.]agents\/notes\/|docs\/)/.test(file)))) {
    docs = checkGovernance(cwd,config.docs,{base,paired:docs})
  }
  const failure = delivery && !delivery.ok ? delivery.requirement
    : docs && !docs.ok ? '文档配对检查失败，见 docs.issues' : undefined
  const result = failure
    ? {ok:false, skipped:true, output:failure}
    : await check(cwd,config.check,config.checkTimeoutMs ?? 300000,signal,checkEnvironment(config.checkEnv ?? []))
  return {head:before,argv:config.check,delivery,docs,...result}
}

async function processTicket(root, config, invoke, item, serialize, signal, allocate, leases, readConfig) {
  const {baseBranch, maxRepairs = 1} = config
  const protectedPaths = config.protectedPaths ?? []
  const integrating = item.state === 'merge-queued'
  if (!integrating) {
    item.attempt++
    item.state = 'running'
  }
  const out = evidenceDir(root,item)
  const traceId = randomUUID().replaceAll('-','')
  const event = (stage, data) => transition(root,item,stage,data)
  const {id,title,body,kind,type,dependsOn,attempt} = item
  const request = (purpose,ref) => allocate({purpose,ref,id,attempt,out})
  let work
  let spec = '', feedback = '', checks = '', diff = '', round = 0, review
  const policyKey = signature(config)
  const liveKey = runSignature(config)
  function verifyConfig() {
    if (readConfig && runSignature(readConfig()) !== liveKey)
      throw new Hold('Merge policy or checks changed. Restart the coordinator.')
  }
  // Only coordinator-observed timings and known numeric counters can enter
  // metrics. A telemetry error must never replay a successful side effect.
  function recordMetric(stage,ok,durationMs,result) {
    try {
      let raw
      try { raw = result?.usage } catch { raw = undefined }
      const usage = {}
      for (const name of ['inputTokens','outputTokens','cachedInputTokens','steps']) {
        const n = raw?.[name]
        if (Number.isSafeInteger(n) && n >= 0) usage[name] = n
      }
      const row = {at:now(),stage,ok,durationMs:Math.max(0,Math.round(durationMs)),usage}
      const { O_APPEND,O_CREAT,O_WRONLY,O_NOFOLLOW } = fs.constants
      const planning = !item.external && ['spec','clarify','tech','spec-fix','spec-check','spec-gate','issue'].includes(stage)
      config.telemetry?.record({...row,traceId,pipeline:planning?'planning':'development',agent:config.runner ?? 'codex'})
      fs.appendFileSync(path.join(out,'metrics.jsonl'),JSON.stringify(row)+'\n',
        {flag:O_APPEND | O_CREAT | O_WRONLY | O_NOFOLLOW,mode:0o600})
    } catch { /* Best effort. Never surface worker data in diagnostics. */ }
  }
  async function measure(stage,action) {
    const start = performance.now()
    let ok = false, result
    try {
      result = await action()
      ok = result !== false
      return result
    } finally { recordMetric(stage,ok,performance.now()-start,result) }
  }
  const stage = (role,work,planning) => measure(planning?.phase ?? role,
    () => perform(role,work,planning))
  async function perform(role,{cwd,branch},planning) {
    const phase = planning?.phase ?? role
    const turn = planning?.round ?? round
    signal?.throwIfAborted()
    event(phase, {round:turn})
    const before = head(cwd)
    const recordDispatch = receipt => fs.appendFileSync(path.join(out,'room.jsonl'),
      JSON.stringify({ at:now(), ...receipt }) + '\n', {mode:0o600})
    const context = executionContext(role, phase)
    const result = await invoke({role,cwd,attempt,recordDispatch,ticket:{id,title,body,kind,type,entry:item.entry,dependsOn:[...dependsOn]},spec,
      feedback: role === 'repair' ? feedback : '',
      base:item.base,head:before,diff,checks,round,signal,context,...planning})
    if (typeof result?.text !== 'string' || !result.text.trim()) throw Error('Empty ' + role + ' result')
    checkStop(result)
    const evidence = JSON.stringify({head:before,text:result.text},null,2)
    fs.writeFileSync(path.join(out, turn + '-' + phase + '.json'), evidence)
    if (phase === 'review') review = evidence
    signal?.throwIfAborted()
    if (head(cwd) !== before || git(cwd,'branch','--show-current').trim() !== branch)
      throw new Hold('Worker changed Git history')
    if (planning || (role !== 'build' && role !== 'repair')) clean(cwd,before)
    return result
  }
  const test = (tree,phase,changed,base) => measure(phase,() => verifyTree(tree,phase,changed,base))
  async function verifyTree({cwd,branch},phase,changed,base) {
    event(phase, {round})
    const before = head(cwd)
    const result = await inspectTree(cwd,config,{before,kind,changed,base,signal})
    checks = JSON.stringify(result)
    fs.writeFileSync(path.join(out,round + '-' + phase + '.json'), checks)
    signal?.throwIfAborted()
    clean(cwd,before)
    if (git(cwd,'branch','--show-current').trim() !== branch) throw new Hold('Worker changed Git history')
    return result.ok
  }
  function baselineOf(specValue, kind) {
    let parsed = specValue
    if (typeof specValue === 'string') { try { parsed = JSON.parse(specValue) } catch { parsed = {} } }
    if (!parsed || typeof parsed !== 'object') parsed = {}
    const ids = acceptedIds(kind, parsed)
    const features = kind === 'feat' && Array.isArray(parsed.features) ? parsed.features.map(row => row?.id).filter(id => typeof id === 'string') : []
    return { acceptance: ids, features }
  }
  // The Technical Plan is produced before build and kept in factory state,
  // never written back to the Issue body, so the ready grant stays valid.
  async function buildTechnicalPlan() {
    const basis = item.baseline
    const budget = config.maxSpecRepairs ?? 2
    let plan, lastErrors = []
    for (let attempt = 0; attempt <= budget; attempt++) {
      const start = performance.now()
      const reply = await stage('tech', work, { phase: 'tech', round: attempt, answers: [], spec, planMode: true,
        technicalPlan: plan ? JSON.stringify(plan) : undefined,
        planErrors: lastErrors.length ? lastErrors : undefined })
      const turnMs = performance.now() - start
      try { plan = JSON.parse(reply.text) } catch { throw new Hold('Invalid technical plan') }
      if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Hold('Invalid technical plan')
      plan.baseline = {...(plan.baseline ?? {}), specVersion: String(SPEC_VERSION), specDigest: basis.digest,
        issueRevision: item.external?.revision ?? item.issue?.digest ?? null,
        acceptance: basis.acceptance, features: basis.features}
      lastErrors = validatePlan(type, plan, { features: basis.features, acceptance: basis.acceptance })
      const baselineErrors = planBaseline(type, plan, { specDigest: basis.digest, specVersion: String(SPEC_VERSION),
        issueRevision: item.external?.revision ?? null, acceptance: basis.acceptance, features: basis.features })
      lastErrors.push(...baselineErrors)
      // Task titles shown in factory state and PRs obey the public-text limits.
      for (const [index, task] of (Array.isArray(plan.tasks) ? plan.tasks : []).entries()) {
        if (typeof task?.title !== 'string') continue
        try { assertPublicText(task.title, 'tasks[' + index + '].title') }
        catch (error) { lastErrors.push(error.message) }
      }
      const gate = planGate(type, plan, { features: basis.features, acceptance: basis.acceptance })
      event('plan-gate', { attempt, ok: gate.ok, errors: gate.errors })
      if (!lastErrors.length) break
      recordMetric('tech', false, turnMs)
      if (attempt >= budget) {
        item.technicalPlan = { ...plan, gateErrors: gate.errors }
        throw new Hold('Technical Plan 门禁未通过：' + lastErrors.slice(0, 5).join('；'))
      }
    }
    item.technicalPlan = plan
    event('plan', { tasks: plan.tasks.length, specVersion: plan.baseline.specVersion, specDigest: plan.baseline.specDigest })
    return plan
  }
  // Requirement-level evidence must trace every acceptance identifier and
  // pass before a candidate may proceed. Missing or failed items block.
  function evidenceGate(evidence) {
    const errors = validateEvidence(evidence, { acceptance: item.baseline?.acceptance ?? [] })
    event('evidence-gate', { ok: errors.length === 0, errors })
    if (errors.length) throw new Hold('交付证据门禁未通过：' + errors.slice(0, 5).join('；'))
  }

  // Evidence is grouped by task-local acceptance, integration and requirement
  // level, and stored with the candidate snapshot in factory state.
  function buildEvidence() {
    const acceptance = item.baseline?.acceptance ?? []
    const rows = acceptance.map(id => {
      const task = (item.technicalPlan?.tasks ?? []).find(task => Array.isArray(task.acceptance) && task.acceptance.includes(id))
      const verdict = checkPassed() ? 'pass' : 'fail'
      const summary = task
        ? '任务 ' + task.id + ' 的本地验收 ' + task.verify?.[0] + ' 与集成检查 ' + verdictOutput(verdict)
        : '集成检查 ' + verdictOutput(verdict)
      return { id, result: verdict, summary }
    })
    return {
      version: '1',
      binding: item.baseline ?? null,
      tasks: (item.technicalPlan?.tasks ?? []).map(task => ({
        id: task.id, result: checkPassed() ? 'pass' : 'fail', summary: '本地验收：' + (task.verify ?? []).join('; ')
      })),
      integration: [{ check: 'check', result: checkPassed() ? 'pass' : 'fail', summary: summaryOf('check') },
        { check: 'integration-check', result: 'pass', summary: '集成复测在合并前执行' }],
      acceptance: rows
    }
  }
  function checkPassed() {
    try { return JSON.parse(checks).ok === true } catch { return false }
  }
  function verdictOutput(verdict) { return verdict === 'pass' ? '通过' : '未通过' }
  function summaryOf(phase) {
    try { const row = JSON.parse(checks); return (phase + ' ' + (row.ok ? '通过' : '未通过') + ' @ ' + String(row.head ?? '').slice(0, 12)) }
    catch { return phase }
  }

  // Progressive context: workers receive the current task, its related
  // feature and acceptance text, global constraint pointers and a reference
  // to load the full Product Spec and Technical Plan by digest.
  function executionContext(role, phase) {
    if (role === 'spec' || role === 'tech' && phase === 'tech' && !item.technicalPlan) return undefined
    if (!item.baseline) return undefined
    let parsed = {}
    try { parsed = JSON.parse(spec) } catch { /* keep empty */ }
    const tasks = item.technicalPlan?.tasks ?? []
    const acceptanceRows = new Map()
    const collect = rows => { for (const row of rows ?? []) if (row?.id) acceptanceRows.set(row.id, row) }
    for (const scenario of parsed.scenarios ?? []) collect(scenario.acceptance)
    collect(parsed.journey)
    collect(parsed.acceptance)
    const features = new Map((parsed.features ?? []).map(row => [row.id, row]))
    const task = tasks.find(row => row.taskId === item.currentTask) ?? tasks[0]
    const taskContext = task ? {
      task,
      features: (Array.isArray(task.features) ? task.features : []).map(id => ({ id, ...(features.get(id) ?? {}) })),
      acceptance: (Array.isArray(task.acceptance) ? task.acceptance : []).map(id => ({ id, ...(acceptanceRows.get(id) ?? {}) })),
      verify: task.verify ?? []
    } : undefined
    const constraints = {
      rules: typeof parsed.rules === 'string' ? parsed.rules : parsed.rules,
      nonFunctional: parsed.constraints,
      journey: parsed.journey ?? [],
      nonGoals: parsed.nonGoals
    }
    const full = {
      spec: { version: parsed.version, digest: item.baseline.digest, ref: 'factory-state:spec' },
      technicalPlan: item.technicalPlan ? { version: item.technicalPlan.version, summary: item.technicalPlan.summary,
        ref: 'factory-state:technicalPlan', digest: item.baseline.digest } : undefined
    }
    return { task: taskContext, constraints, full }
  }

  // The Plan binds the Product Spec digest, feature and acceptance ids and the
  // Issue revision. Any change means the ready grant or the plan is stale.
  function verifyBaseline() {
    if (!item.baseline) return
    if (item.external) {
      const {revision} = item.external
      const current = item.externalRevision
      if (current && revision !== current) throw new Hold('Issue 正文已变化，就绪授权失效；旧计划基准过期，请人工重新标记就绪')
      if (item.baseline.issueRevision && revision !== item.baseline.issueRevision)
        throw new Hold('Issue revision 已变化，旧计划基准过期，请人工重新标记就绪')
    }
    const nowDigest = item.baseline.digest
    const planDigest = item.technicalPlan?.baseline?.specDigest
    if (nowDigest && planDigest && nowDigest !== planDigest)
      throw new Hold('产品规格版本已变化，旧计划基准过期，请退回需求侧重新确认')
  }
  // An explicit stop signal from a worker means product behavior is proposed to change.
  function checkStop(result) {
    if (result?.needsProduct === true || result?.stop === 'needs-product' || result?.status === 'needs-product')
      throw new Hold('执行岗位提出改变产品行为的提议，已停止并退回需求侧确认')
  }

  async function prepare() {
    event('start')
    verifyConfig()
    // A late arrival must snapshot the base after any in-flight integration.
    item.base = await serialize(() => {
      signal?.throwIfAborted()
      return preflight(root,baseBranch)
    })
    signal?.throwIfAborted()
    if (item.external && item.external.base !== item.base) throw new Hold('Worker checkout differs from scheduled base')
    work = await request('work',item.base)
    item.branch = work.branch
    // A research Issue never enters development: no Technical Plan, code review or merge.
    if (type === 'research') throw new Hold('research Issue 不进入开发：需人工复核证据、记录结论后关闭')
    if (item.external) {
      // Scope and acceptance were admitted by the external backlog. The Product
      // Spec comes from the Issue body; legacy task lists are reference only.
      const admitted = parseIssueBody({body,title,labels:[],number:item.external.number ?? 1})
      if (admitted.type === 'research') throw new Hold('research Issue 不进入开发：需人工复核证据、记录结论后关闭')
      const missing = ['goal','scope','acceptance'].filter(name => {
        if (name === 'acceptance') return !admitted.acceptance.length
        return !String(admitted.spec?.[name] ?? '').trim()
      })
      if (missing.length) throw new Hold('需求正文缺少：' + missing.join('、') + '，请补全后重新标记就绪')
      const digest = createHash('sha256').update(body).digest('hex')
      item.baseline = { type, digest, issueRevision: item.external.revision, version: admitted.spec.version,
        ...admitted.baseline }
      spec = JSON.stringify(admitted.spec)
      await buildTechnicalPlan()
    } else {
      // A nonempty reply may still violate the stage protocol. Delay accounting
      // until the parser accepts it, or attribute a rejection to its own phase.
      let pending
      function finish(ok) {
        if (pending) recordMetric(pending.phase,ok,pending.duration,pending.result)
        pending = undefined
      }
      const checked = await planSpec({
        item, checkpoint:(stage,data) => {
          finish(stage !== 'spec-gate' || data.ok !== false || pending?.phase !== 'spec-check')
          if (stage === 'spec-gate') recordMetric(stage,data.ok,data.durationMs)
          event(stage,data)
        }, repairs:config.maxSpecRepairs ?? 2,
        run:async (phase,current,reason,answers,step) => {
          const role = planningRole(phase,item.entry)
          finish(true)
          const start = performance.now()
          pending = {phase}
          try {
            pending.result = await perform(role,work,{phase,answers,round:step,spec:current,feedback:reason})
            return pending.result.text
          } finally { pending.duration = performance.now() - start }
        }
      }).catch(error => { finish(false); throw error })
      finish(true)
      if (!checked) {
        await work.release(item.base)
        work = undefined
        delete item.branch
        item.state = 'needs-clarification'
        return event(item.state,{questionId:item.planning.pending.questionId})
      }
      verifyConfig()
      signal?.throwIfAborted()
      spec = JSON.stringify(checked.spec)
      item.baseline = { type, digest: checked.digest, ...baselineOf(checked.spec, type) }
      event('issue',{provider:config.issues.provider,digest:checked.digest})
      try {
        const register = () => ensureIssue(root,config.issues,{id,title,type,...checked,previous:item.issue,signal,beforeCreate:verifyConfig})
        item.issue = config.issues.provider === 'none' ? await register() : await measure('issue',register)
      } catch (error) {
        throw new Hold('Issue: ' + error.message)
      }
      event('issue-ready',{provider:item.issue.provider,number:item.issue.number})
      verifyConfig()
      if (config.pipelines) {
        await work.release(item.base)
        work = undefined
        delete item.branch
        item.state = 'planned'
        return event('planned',{number:item.issue.number})
      }
      await buildTechnicalPlan()
    }
    verifyBaseline()
    for (;;) {
      const before = round ? 'repair' : 'build'
      verifyBaseline()
      await stage(before, work)
      git(work.cwd,'add','-A')
      // A failed candidate already differs from the base. Check repair
      // progress separately, then validate the full proposed delivery.
      if (round && !git(work.cwd,'diff','--cached','--name-only','-z','HEAD','--')) {
        throw new Hold('NO_CHANGES: repair 未改变上一轮候选，请核对检查或评审反馈并在指定工作树中落实修复。')
      }
      gate(work.cwd,protectedPaths,['--cached',item.base],round
        ? 'NO_CHANGES: repair 将全部候选变更还原至基线，请核对交付范围并保留必要改动。'
        : 'NO_CHANGES: build 未产生可提交的变更，请核对工作树、目标文件及忽略规则。')
      // A repair may remove a bad or private intermediate change. In PR
      // mode only the final checked tree belongs in the published history.
      const amend = round && config.delivery.mode === 'pull-request' ? ['--amend'] : []
      git(work.cwd,'commit',...amend,'--no-gpg-sign','-m', 'factory(' + id + '): ' + (round ? 'repair ' + round : 'build'))
      item.head = head(work.cwd)
      clean(work.cwd,item.head)
      const changed = gate(work.cwd,protectedPaths,[item.base,item.head])
      diff = git(work.cwd,'diff','--stat',item.base,item.head)
      const inspection = await request('inspection-' + round,item.head)
      try {
        if (await test(inspection,'check',changed,item.base)) {
          // The reviewer supplies observations, never a branch decision.
          await stage('review',inspection)
          break
        } else feedback = 'Check failed: ' + checks
        if (round >= maxRepairs) throw new Hold('Repair budget exhausted: see ' + round + '-' + item.stage + '.json')
        round++
      } finally { await inspection.release(item.head) }
    }
    event('policy',{round})
    verifyConfig()
    const evidence = buildEvidence()
    evidenceGate(evidence)
    const result = assess(root,config,item,item.base,item.head)
    const candidate = {
      ...result,id,attempt,round,kind,base:item.base,head:item.head,branch:item.branch,
      requested:!!item.needsHuman, config:policyKey, check:digest(checks), review:digest(review)
    }
    const snapshot = JSON.stringify(candidate,null,2)
    fs.writeFileSync(path.join(out,'policy.json'),snapshot,
      {flag:'wx',mode:0o600,flush:true})
    fs.writeFileSync(path.join(out,'evidence.json'),JSON.stringify(evidence,null,2),{mode:0o600})
    item.merge = {mode:result.mode,reasons:result.reasons,lines:result.lines,snapshot:digest(snapshot)}
    item.evidence = evidence
    validateSnapshot(root,item)
    if (item.external) {
      // A checked candidate is not an integration or delivery authorization.
      // Only the live lease owner can pass it back to the coordinator.
      const ref = prRef(item)+'head'
      git(root,'update-ref','--no-deref',ref,item.head,'')
      await work.release(item.head,ref)
      work = undefined
      item.state = 'candidate'
      return event('candidate',{head:item.head,round})
    }
    if (result.needsHuman && config.approval?.auto) {
      // A stale watch session must not transmit after the operator opts out.
      try {
        const live = readConfig ? approvalPolicy(readConfig()) : config.approval
        if (live?.auto && live.provider === config.approval.provider && live.model === config.approval.model)
          await collectAdvice(root,item,live,result,()=>validateSnapshot(root,item))
      } catch { /* Even an unwritable advisory receipt cannot block manual review. */ }
      verifyConfig()
      validateSnapshot(root,item)
    }
    if (!result.needsHuman) item.merge.queuedAt = now()
    item.state = result.needsHuman ? 'needs-human' : 'merge-queued'
    event(item.state,{round,head:item.head})
    leases.set(id,work)
  }

  function verifyAdmission() {
    verifyConfig()
    return admission(root,item,policyKey)
  }

  async function integrate() {
    const candidate = verifyAdmission()
    round = candidate.round
    const latest = preflight(root,baseBranch)
    try { git(root,'merge-base','--is-ancestor',item.base,latest) }
    catch { throw new Hold('Base moved during integration: history rewritten') }
    gate(root,protectedPaths,[item.base,item.head])
    const verified = assess(root,config,item,item.base,item.head)
    if (verified.needsHuman !== candidate.needsHuman || candidate.mode !== verified.mode ||
        JSON.stringify(verified.reasons) !== JSON.stringify(candidate.reasons))
      throw new Hold('Candidate risk assessment changed')
    item.state = 'running'
    event('integrate',{latest,round})
    const staging = await request('integration',latest)
    let target = latest
    try {
      try { git(staging.cwd,'merge','--no-gpg-sign','--no-ff','--no-edit',item.head) }
      catch (err) {
        if (git(staging.cwd,'ls-files','--unmerged')) throw new Hold('Integration conflict: see workspaces.jsonl')
        throw err
      }
      target = head(staging.cwd)
      const changed = gate(staging.cwd,protectedPaths,[latest,target])
      const final = assess(root,config,item,latest,target)
      if (final.needsHuman && (!candidate.needsHuman || final.reasons.some(r=>!candidate.reasons.includes(r))))
        throw new Hold('New risk during integration')
      if (!await test(staging,'integration-check',changed,latest)) throw new Hold('Integration check failed')
      if (preflight(root,baseBranch) !== latest) throw new Hold('Base moved during integration')
      verifyAdmission()
      const current = ticket(root,id)
      if (JSON.stringify(current) !== JSON.stringify(item))
        throw new Hold('Decision changed during integration')
      signal?.throwIfAborted()
      if (config.delivery.mode === 'pull-request') {
        // Pin both commits before releasing native workspaces. Integration
        // tests the paired tree; only the original candidate may be pushed.
        git(root,'update-ref','--no-deref',prRef(item)+'head',item.head,item.prBase ? item.head : '')
        git(root,'update-ref','--no-deref',prRef(item)+'integration/'+target,target,'')
        item.prBase = latest
        item.prTested = target
        item.prCheck = digest(checks)
        item.state = 'pr-ready'
        event(item.state,{latest,target,head:item.head})
        return
      }
      item.target = target
      event('fast-forward',{target})
      git(root,'merge','--ff-only','--no-overwrite-ignore',target)
      item.state = 'merged'
      event('merged',{target})
    } finally { await staging.release(target,item.state === 'pr-ready' ? prRef(item)+'integration/'+target : undefined) }
  }

  try {
    if (!integrating) return await prepare()
    work = leases.get(id)
    leases.delete(id)
    await serialize(async () => {
      signal?.throwIfAborted()
      await measure('integrate',integrate)
    })
    await work?.release(item.head,item.state === 'pr-ready' ? prRef(item)+'head' : undefined)
  } catch (err) {
    // If recording success failed after fast-forward, keep the durable checkpoint
    // in 'running'. The next coordinator reconciles it against Git before retry.
    if (item.state === 'merged') throw err
    if (signal?.aborted && item.state === 'merge-queued') return
    if (work && !item.head && ['issue','spec-gate','clarify'].includes(item.stage)) {
      try {
        clean(work.cwd,item.base)
        await work.release(item.base)
        work = undefined
        delete item.branch
      } catch { /* keep unexpected changes for operator inspection */ }
    }
    work?.retain()
    if (err instanceof SpecBlocked) err = new Hold(err.message)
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

function validateLease(config,issue,base) {
  if (!config.pipelines || issue?.ready!==true || !oid(base) || !Number.isSafeInteger(issue.number) || issue.number<1 ||
      issue.key!==config.pipelines.provider+':'+config.pipelines.repository.toLowerCase()+'#'+issue.number ||
      !issue.generation || !/^[0-9a-f]{64}$/.test(issue.revision) ||
      !config.check?.length || config.delivery?.mode !== 'pull-request') throw Error('Invalid development lease')
  // A research Issue never enters the development line, even when marked ready.
  if (requirementType(issue.type) === 'research' || issue.research === true)
    throw Error('research Issue 不进入开发：需人工复核证据、记录结论后关闭')
}

// Worker digests are untrusted. Re-run the coordinator's policy and reviewer
// independently, using a second clean checkout even for ignored build outputs.
export async function verifyRemoteCandidate(root,config,invoke,{id,issue,head:revision,signal}) {
  const base = issue?.base
  validateLease(config,issue,base)
  validId(id)
  signal?.throwIfAborted()
  if (!oid(revision) || typeof invoke !== 'function' || !Array.isArray(config.check) ||
      config.check.some(arg=>typeof arg!=='string') || typeof issue.body!=='string' ||
      typeof issue.title!=='string' || preflight(root,config.baseBranch)!==base ||
      git(root,'show','-s','--format=%P',revision).trim()!==base)
    throw new Hold('Invalid remote candidate or stale base')
  const tree = git(root,'rev-parse',revision+'^{tree}').trim()
  const changed = gate(root,config.protectedPaths??[],[base,revision])
  const type = requirementType(issue.type)
  const settings = {...config,docs:docPolicy(config)}
  const out = dir(stateDir(root),'remote-checks',id,randomUUID())
  const allocate = workspacePool(root,config.baseBranch,workspaceProvider(root,settings))
  const save = (name,bytes)=>fs.writeFileSync(path.join(out,name),bytes,{mode:0o600,flag:'wx',flush:true})
  async function inspect(round,action) {
    signal?.throwIfAborted()
    const lease = await allocate({purpose:'inspection-'+round,ref:revision,id,attempt:1,out})
    const {cwd,branch} = lease
    try {
      signal?.throwIfAborted()
      const value = await action(cwd)
      signal?.throwIfAborted()
      clean(cwd,revision)
      // A skipped or assume-unchanged entry can hide edits from git status.
      if (git(cwd,'branch','--show-current').trim()!==branch || git(cwd,'write-tree').trim()!==tree ||
          git(cwd,'ls-files','-v','-z').split('\0').some(row=>row && !row.startsWith('H ')))
        throw new Hold('Remote inspection changed the candidate')
      return value
    } finally { await lease.release(revision) }
  }
  const checks = await inspect(0,async cwd=>{
    const result = await inspectTree(cwd,settings,{before:revision,kind:'software',changed,base,signal})
    const bytes = JSON.stringify(result)
    save('check.json',bytes)
    if (!result.ok) throw new Hold('Coordinator check failed')
    return bytes
  })
  const {title,body} = issue
  const review = await inspect(1,async cwd=>{
    const recordDispatch = receipt=>fs.appendFileSync(path.join(out,'room.jsonl'),
      JSON.stringify({at:now(),...receipt})+'\n',{mode:0o600})
    const result = await invoke({role:'review',cwd,attempt:1,round:0,recordDispatch,
      ticket:{id,title,body,kind:'software',type,entry:planningEntry(type),dependsOn:[]},
      spec:JSON.stringify({type,goal:title,requirements:body}),feedback:'',base,head:revision,
      diff:git(cwd,'diff','--no-ext-diff','--no-textconv','--stat',base,revision,'--'),checks,signal})
    if (typeof result?.text!=='string' || !result.text.trim()) throw new Hold('Empty coordinator review')
    const bytes = JSON.stringify({head:revision,text:result.text})
    save('review.json',bytes)
    return bytes
  })
  signal?.throwIfAborted()
  if (preflight(root,config.baseBranch)!==base || git(root,'rev-parse',revision+'^{tree}').trim()!==tree ||
      fs.readFileSync(path.join(out,'check.json'),'utf8')!==checks ||
      fs.readFileSync(path.join(out,'review.json'),'utf8')!==review)
    throw new Hold('Remote candidate or coordinator evidence changed')
  return {id,base,head:revision,check:digest(checks),review:digest(review)}
}

// A lease is one attempt. The caller must validate it before invoking this
// function and fence the result again before any remote write.
export async function developIssue(root,config,invoke,{issue,id,base,signal}) {
  validateLease(config,issue,base)
  const type = requirementType(issue.type)
  const settings = {...config,docs:docPolicy(config),merge:mergePolicy(config),delivery:deliveryPolicy(config)}
  const item = save(root,{id:validId(id),title:issue.title,body:issue.body,type,entry:planningEntry(type),
    kind:'software',needsHuman:false,dependsOn:[],state:'running',attempt:0,createdAt:now(),
    externalRevision:issue.revision,
    external:{key:issue.key,generation:issue.generation,revision:issue.revision,base}},true)
  const allocate = workspacePool(root,config.baseBranch,workspaceProvider(root,settings))
  await processTicket(root,settings,invoke,item,fn=>fn(),signal,allocate,new Map())
  if (item.state !== 'candidate') throw Error('Development blocked at '+item.stage+' :: '+(item.error??'')+' :: '+JSON.stringify(item.error??''))
  const candidate = validateSnapshot(root,item)
  return {id,base,head:item.head,check:candidate.check,review:candidate.review}
}

export async function run(root, config, invoke, {watch=false,signal,readConfig,autoMerge,onPlanning,workspaces=workspaceProvider(root,config)}={}) {
  root = fs.realpathSync(root)
  if (config.pipelines && (!['gh','glab'].includes(config.pipelines.provider) ||
      config.pipelines.provider !== issuePolicy(config).provider)) throw Error('Planning requires matching external Issue provider')
  const approval = approvalPolicy(config)
  config = {...config, issues:issuePolicy(config), docs:docPolicy(config), merge:mergePolicy(config), delivery:deliveryPolicy(config)}
  if (approval) config.approval = approval
  const {baseBranch,concurrency=2,maxRepairs=1,check:argv,pollMs=1000,checkTimeoutMs=300000} = config
  if (fs.realpathSync(git(root,'rev-parse','--show-toplevel').trim()) !== root) throw Error('Expected repository root')
  if (!Number.isInteger(config.maxSpecRepairs ?? 2) || (config.maxSpecRepairs ?? 2) < 0 || (config.maxSpecRepairs ?? 2) > 8 ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64 ||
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
  const active = new Map()
  const leases = new Map()
  const nextMergeCheck = new Map()
  let tail = Promise.resolve()
  let wake, fatal
  function finished(id, error) {
    active.delete(id)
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
    for (const item of status(root).filter(t => !t.external && t.state === 'running')) {
      // Crash between updating Git and recording success must not replay a merged ticket.
      let merged = false
      if (config.delivery.mode === 'local' && oid(item.target)) {
        try { git(root,'merge-base','--is-ancestor',item.target,'refs/heads/' + baseBranch); merged = true }
        catch { /* require explicit retry */ }
      }
      item.state = item.stage = merged ? 'merged' : 'failed'
      if (!merged) item.error = 'Coordinator interrupted. Inspect previous attempt before retry.'
      save(root,item)
    }
    while (!signal?.aborted && !fatal) {
      const items = status(root).filter(t=>!t.external)
      const done = new Set(items.filter(t=>t.state === 'merged').map(t=>t.id))
      // Durable admission order survives restarts. Human waits occupy no worker slot.
      const ready = items.filter(t=>!config.pipelines && t.state === 'merge-queued')
        .sort((a,b)=>String(a.merge?.queuedAt).localeCompare(String(b.merge?.queuedAt)) || a.id.localeCompare(b.id))
      for (const item of items) if (item.state === 'rejected' && leases.has(item.id)) {
        leases.get(item.id).retain()
        leases.delete(item.id)
      }
      for (const item of [...ready,...items.filter(t=>t.state === 'queued')]) {
        if (active.size >= concurrency || signal?.aborted) break
        if (active.has(item.id) || !item.dependsOn.every(id=>done.has(id))) continue
        const job = processTicket(root,config,invoke,item,serialize,signal,allocate,leases,readConfig).then(async () => {
          if (!config.pipelines || !item.origin || !onPlanning || signal?.aborted) return
          // An unavailable room must never turn a durable Issue into a retry.
          try { await onPlanning(item) }
          catch { console.error('群通知未确认，请按工单 ID 查询进度。', item.id) }
        })
        active.set(item.id,job)
        job.then(() => finished(item.id), err => finished(item.id,err))
      }
      // Do not stall in-flight builds with synchronous GitHub API checks.
      if (!config.pipelines && !active.size && config.delivery.autoMerge && typeof autoMerge === 'function') {
        for (const item of items) {
          if (signal?.aborted) break
          if (item.state !== 'pr-open' || item.autoMerge === 'merged' || item.merge?.decision ||
              Date.now() < nextMergeCheck.get(item.id)) continue
          nextMergeCheck.set(item.id,Date.now()+60000)
          try {
            const live = readConfig ? readConfig() : config
            if (signature(live) === signature(config))
              deliver(root,live,item.id,'auto-merge',autoMerge)
          } catch {
            // A stale candidate, busy delivery lock or unavailable service
            // cannot authorize a remote write or block unrelated tickets.
          }
        }
      }
      if (!active.size && !watch) break
      await waitForWork()
    }
    await Promise.all(active.values())
    if (fatal) throw fatal
    return status(root)
  } finally {
    await Promise.allSettled(active.values())
    try { for (const work of leases.values()) work.retain() } finally { release() }
  }
}
