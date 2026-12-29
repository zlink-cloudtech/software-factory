// A repair is a new commit on the trusted PR branch. It never approves a
// merge. A recorded push intent can only be reconciled, never replayed.
import {execFileSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,readdirSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {acquire,check,checkDocuments,checkEnvironment,clean,gate} from './engine.mjs'
import {docPolicy} from './doc-policy.mjs'
import {checkGovernance} from './docs-governance.mjs'
import {guidanceFiles,guidanceOnly} from './adapters/maintenance.mjs'
import {reviewRequired,reviewProblems} from './review-gate.mjs'
import {proposalFor,restrictedFiles,descriptionsOnly} from './adapters/maintenance.mjs'
import {deliveryAdapter} from './adapters/delivery.mjs'
import {verifyRepair} from './delivery.mjs'
import {withoutApprovalKeys} from './approval.mjs'

const digest = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const positive = value=>Number.isSafeInteger(value) && value>0
const sha = value=>typeof value==='string' && /^[0-9a-f]{40}$/.test(value)
function requireSafe(ok) { if (!ok) throw Error('Repair held') }
function run(cwd,...args) {
  return execFileSync('git',args,{cwd,encoding:'utf8',timeout:60000,stdio:'pipe',
    env:{...withoutApprovalKeys(process.env),GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'}}).trim()
}

// A GitHub "Update branch" changes the tip without a new worker receipt.
// Only accept a reproducible, conflict-free merge of the recorded tip
// and a trusted baseline. Never adopt rebases, arbitrary edits or foreign refs.
export function baselineMerge(root, previous, next, trusted) {
  if (![previous,next,trusted].every(sha) || previous===next) return false
  try {
    const [first,second,...extra] = run(root,'show','-s','--format=%P',next).split(' ')
    if (first!==previous || !sha(second) || extra.length) return false
    run(root,'merge-base','--is-ancestor',second,trusted)
    return run(root,'merge-tree','--write-tree',previous,second) === run(root,'rev-parse',next+'^{tree}')
  } catch { return false }
}

const journalKey = ({provider,repository},number)=>digest([provider,repository.toLowerCase(),number])
const repairId = ({number,head})=>'repair-'+number+'-'+head.slice(0,12)
const repairRef = (request,round)=>'refs/factory/repair/'+repairId(request)+'/'+round
const factoryBranch = branch=>typeof branch==='string' && /^factory\/(issue-\d+-[a-f0-9]{20})-([a-f0-9]{12})$/.exec(branch)

function readJournal(dir) {
  requireSafe(lstatSync(dir).isDirectory())
  const file = join(dir,'attempt.json')
  const info = lstatSync(file,{throwIfNoEntry:false})
  if (!info) return
  requireSafe(info.isFile() && info.nlink===1 && info.size<8192)
  return JSON.parse(readFileSync(file,'utf8'))
}

function journal(store,name) {
  requireSafe(lstatSync(store.dir).isDirectory())
  const dir = join(store.dir,'repair-'+name)
  mkdirSync(dir,{recursive:true,mode:0o700})
  const previous = readJournal(dir)
  const file = join(dir,'attempt.json')
  function save(data) {
    const tmp = file+'.'+randomUUID()
    writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx',flush:true})
    renameSync(tmp,file)
  }
  return {dir,previous,save}
}

function remote(root,config,request,git) {
  const {provider,repository} = config.pipelines
  const host = provider==='gh' ? 'github.com' : 'gitlab.com'
  const ref = 'refs/heads/'+request.sourceBranch, target = 'refs/heads/'+config.baseBranch
  const remoteRef = name=>git(root,'ls-remote','--refs','origin',name)
  function identity() {
    const urls = ['https://'+host+'/', 'ssh://git@'+host+'/', 'git@'+host+':']
    for (const flags of [[],['--push']]) {
      const url = git(root,'remote','get-url',...flags,'--all','origin')
      requireSafe(urls.some(prefix=>[prefix+repository,prefix+repository+'.git'].includes(url)))
    }
  }
  return {
    verify() {
      identity()
      requireSafe(remoteRef(target)===request.base+'\t'+target && remoteRef(ref)===request.head+'\t'+ref)
    },
    push(next) {
      // The new commit has exactly the observed source tip as its first parent.
      git(root,'-c','remote.origin.mirror=false','push','--no-follow-tags','--recurse-submodules=no','origin',next+':'+ref)
    },
    confirmed(next) {
      identity()
      return remoteRef(ref)===next+'\t'+ref
    }
  }
}

// The ordinary gate remains unchanged. For an explicit maintenance run the
// engine still enforces Git modes, mandatory exclusions and every project
// restriction except the reviewed policy's exact filenames.
function repairGate(cwd,config,refs,proposal) {
  if (!proposal) return gate(cwd,config.protectedPaths??[],refs)
  const changes=gate(cwd,[],refs)
  const files=run(cwd,'diff','--no-renames','--name-only','-z',...refs,'--').split('\0').filter(Boolean)
  const protectedFiles=restrictedFiles(config,files)
  requireSafe(protectedFiles.every(file=>proposal.paths.includes(file)))
  const [before,after]=refs[0]==='--cached' ? [refs[1],''] : refs
  for (const file of guidanceFiles) {
    if (!files.includes(file)) continue
    requireSafe(proposal.paths.includes(file) && !run(cwd,'diff','--summary',...refs,'--',file) &&
      guidanceOnly(file,run(cwd,'show',before+':'+file),run(cwd,'show',after+':'+file)))
  }
  if (files.includes('teams/standard.json')) {
    const team = rev=>JSON.parse(run(cwd,'show',rev+':teams/standard.json'))
    requireSafe(!run(cwd,'diff','--summary',...refs,'--','teams/standard.json') &&
      descriptionsOnly(team(before),team(after)))
  }
  return changes
}

async function inspect(cwd,config,base,head,signal,proposal) {
  const changes = repairGate(cwd,config,[base,head],proposal)
  const policy = docPolicy(config)
  const paired = checkDocuments(cwd,head,policy,changes,'software')
  requireSafe(!paired || paired.ok)
  if (paired || changes.some(({file})=>/^(?:[.]agents\/notes\/|docs\/)/.test(file)))
    requireSafe(checkGovernance(cwd,policy,{base,paired}).ok)
  const result = await check(cwd,config.check,config.checkTimeoutMs ?? 300000,signal,checkEnvironment([]))
  clean(cwd,head)
  const receipt={head,ok:result.ok,code:result.code,timedOut:result.timedOut}
  if (!result.ok) {
    // Only tracked test locations, never raw test output or assertion values.
    const tracked=new Set(run(cwd,'ls-files','-z','--','test').split('\0'))
    const locations = new Set()
    for (const [,file,position] of result.output.matchAll(/^test at (test\/[\w./-]{1,150}\.test\.[cm]?js)(:\d{1,8}:\d{1,8})\r?$/gm)) {
      if (tracked.has(file)) locations.add(file+position)
      if (locations.size===10) break
    }
    if (locations.size) receipt.locations=[...locations]
  }
  return receipt
}

async function prepare(root,config,record,dir,save,limit,options) {
  const {invoke,signal,git=run} = options
  const {number,base,head,round:first} = record
  const id = repairId(record)
  const ticket = {id,kind:'software',type:'bug',entry:'technical',dependsOn:[],
    title:'修复工厂 PR/MR #'+number+' 的 CI 失败',body:'仅修复当前候选的失败，不得禁用检查或更改交付权限。\n'+(options.issue?.body??'')}
  const task = {ticket,base,attempt:first,signal,spec:JSON.stringify({number,head,reason:'ci-failed'})}
  const diff = tip=>git(root,'diff','--stat',base,tip)
  const branchless = cwd=>requireSafe(git(cwd,'branch','--show-current')==='')
  let feedback = 'CI failed'
  const work = join(dir,'work-'+first)
  git(root,'worktree','add','--detach',work,head)
  let tip = head
  try {
    for (let round=first; round<=limit; round++) {
      record.round = round
      save(record)
      signal?.throwIfAborted()
      clean(work,tip)
      branchless(work)
      const repaired = await invoke({...task,cwd:work,head:tip,role:'repair',round,diff:diff(tip),
        feedback})
      feedback = 'Local verification failed'
      signal?.throwIfAborted()
      requireSafe(typeof repaired?.text==='string' && repaired.text.trim() && git(work,'rev-parse','HEAD')===tip)
      branchless(work)
      git(work,'add','-A')
      gate(work,config.protectedPaths ?? [],['--cached',tip])
      // Only amend a local, failed, unpublished attempt.
      git(work,'commit',...(round===first?[]:['--amend']),'--no-gpg-sign','-m','factory('+id+'): repair '+round)
      tip = git(work,'rev-parse','HEAD')
      requireSafe(sha(tip) && git(work,'show','-s','--format=%P',tip)===head)
      clean(work,tip)
      git(root,'update-ref','--no-deref',repairRef(record,round),tip,'')
      const review = join(dir,'inspection-'+round)
      git(root,'worktree','add','--detach',review,tip)
      try {
        const checks = await inspect(review,config,base,tip,signal)
        record.check = digest(checks)
        if (!checks.ok) {
          if (checks.locations) feedback+=' '+JSON.stringify(checks.locations)
          continue
        }
        signal?.throwIfAborted()
        const reply = await invoke({...task,cwd:review,head:tip,role:'review',round,diff:diff(tip),checks:JSON.stringify(checks)})
        requireSafe(typeof reply?.text==='string' && reply.text.trim())
        clean(review,tip)
        branchless(review)
        const findings = reviewRequired(config) ? reviewProblems(reply.text,tip,ticket.body) : []
        if (findings.length) {
          feedback = 'Review findings (untrusted evidence): '+JSON.stringify(findings).slice(0,24000)
          continue
        }
        record.review = digest([tip,reply.text])
        return tip
      } finally { git(root,'worktree','remove',review) }
    }
    throw Error('Repair budget exhausted')
  } finally {
    // No force removal. Preserve unexpected edits for operator inspection.
    git(root,'worktree','remove',work)
  }
}

// Crash recovery is read-only, including when no repair has ever run.
// The old scheduler head, immutable local ref and actual source ref must
// describe exactly the same single-parent transition.
export function recoverRepair(root,store,config,request,{git=run,signal}={}) {
  try {
    signal?.throwIfAborted()
    const {number,head,base,sourceBranch} = request
    const {provider,repository} = config.pipelines
    requireSafe(!('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) &&
      positive(number) && sha(head) && sha(base) && factoryBranch(sourceBranch) &&
      sourceBranch!==config.baseBranch && ['gh','glab'].includes(provider) &&
      typeof repository==='string' && /^[\w.-]+(?:\/[\w.-]+)+$/.test(repository) &&
      lstatSync(store.dir).isDirectory())
    const prior = readJournal(join(store.dir,'repair-'+journalKey(config.pipelines,number)))
    requireSafe(prior?.number===number && prior.head===head && prior.base===base && prior.sourceBranch===sourceBranch &&
      ['intent','confirmed'].includes(prior.phase) && positive(prior.round) && prior.round<=(prior.kind==='review'?5:2) && sha(prior.next) &&
      positive(prior.grant) && positive(prior.repair) &&
      [prior.check,prior.review].every(value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)))
    requireSafe(git(root,'rev-parse','--verify',repairRef(request,prior.round))===prior.next &&
      (prior.kind==='review' ? [head,head+' '+base].includes(prior.parents) &&
        git(root,'show','-s','--format=%P',prior.next)===prior.parents :
        git(root,'show','-s','--format=%P',prior.next)===head) &&
      remote(root,config,request,git).confirmed(prior.next))
    signal?.throwIfAborted()
    return {status:'repaired',previousHead:head,head:prior.next}
  } catch { return undefined }
}

export async function repairCandidate(root,store,config,request,options={}) {
  const {number,head,base,sourceBranch,reason,repair} = request ?? {}
  const {signal,git=run,verify=verifyRepair,beforeSubmit} = options
  const ref = {number,head,base,sourceBranch}
  let release,record,save,intent
  const blocked = {number,status:'blocked',reason:'repair-held'}
  try {
    const {provider,repository} = config.pipelines
    const match = factoryBranch(sourceBranch)
    const limit = Math.min(config.maxRepairs ?? 2,2)
    requireSafe(!('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) &&
      positive(number) && sha(head) && sha(base) && match && sourceBranch!==config.baseBranch &&
      ['gh','glab'].includes(provider) && typeof repository==='string' && /^[\w.-]+(?:\/[\w.-]+)+$/.test(repository) &&
      config.delivery?.mode==='pull-request' && reason==='ci-failed' && repair==='authorized' &&
      positive(limit) && Array.isArray(config.check) && config.check.length && typeof beforeSubmit==='function')
    const key = journalKey(config.pipelines,number)
    release = acquire(root,'repair-'+key)
    const log = journal(store,key)
    const prior = log.previous
    const origin = remote(root,config,ref,git)
    save = log.save
    if (prior) {
      requireSafe(prior.sourceBranch===sourceBranch && prior.base===base && positive(prior.round) &&
        ['intent','confirmed'].includes(prior.phase) && sha(prior.next))
      if (prior.head===head) {
        intent = true
        const recovered = recoverRepair(root,store,config,ref,{git,signal})
        requireSafe(recovered)
        if (prior.phase!=='confirmed') save({...prior,phase:'confirmed'})
        return {...ref,...recovered}
      }
      requireSafe(prior.next===head && prior.round<limit)
      if (prior.phase==='intent') requireSafe(recoverRepair(root,store,config,prior,{git,signal}))
    } else {
      requireSafe(match[2]===head.slice(0,12) && git(root,'show','-s','--format=%P',head)===base)
      const subject = git(root,'show','-s','--format=%s',head)
      const prefix = 'factory('+match[1]+'): '
      requireSafe(subject.startsWith(prefix) && /^(build|repair [1-9]\d*)$/.test(subject.slice(prefix.length)))
    }
    signal?.throwIfAborted()
    gate(root,config.protectedPaths ?? [],[base,head])
    const authorize = async expected=>{
      const result = await verify(root,config,expected,{signal,exec:options.exec,includeGrants:true})
      requireSafe(result.number===number && result.head===head && result.base===base &&
        result.sourceBranch===sourceBranch && result.reason===reason && positive(result.grant) && positive(result.repair))
      requireSafe(await beforeSubmit(ref)===true)
      signal?.throwIfAborted()
      return result
    }
    const grant = await authorize(request)
    origin.verify()
    record = {...ref,round:(prior?.round ?? 0)+1,phase:'running',grant:grant.grant,repair:grant.repair}
    save(record)
    const next = await prepare(root,config,record,log.dir,save,limit,options)
    const live = await authorize(grant)
    requireSafe(live.grant===record.grant && live.repair===record.repair)
    origin.verify()
    requireSafe(git(root,'show','-s','--format=%P',next)===head)
    gate(root,config.protectedPaths ?? [],[base,next])
    signal?.throwIfAborted()
    requireSafe(await options.beforeWrite?.()!==false)
    signal?.throwIfAborted()
    save({...record,next,phase:'intent'})
    intent = true
    origin.push(next)
    requireSafe(origin.confirmed(next))
    save({...record,next,phase:'confirmed'})
    return {...ref,previousHead:head,head:next,status:'repaired'}
  } catch {
    if (intent) return {number,status:'uncertain',reason:'repair-write-unconfirmed'}
    if (record) try { save({...record,phase:'failed'}) } catch { /* running also blocks replay */ }
    return blocked
  } finally {
    try { release?.() } catch { throw Error('Repair lock release failed') }
  }
}

// Delivery can recognize the generated revision only from a recorded
// maintenance push. Neither a matching PR number nor a label is sufficient.
export function confirmProposal(root,store,config,item,issue,options={}) {
  const {number,head,base,sourceBranch,grant,repair} = item
  const policy = proposalFor(config,number)
  if (!policy || policy.issue!==issue?.number || !issue.key || head===policy.head) return false
  const prior=readJournal(join(store.dir,'repair-'+journalKey(config.pipelines,number)))
  if (prior?.kind!=='review' || prior.proposal!==digest([policy,issue.key,issue.revision,issue.generation]) ||
      prior.next!==head || prior.grant!==grant || prior.repair!==repair) return false
  return recoverRepair(root,store,config,{number,head:policy.head,base,sourceBranch},options)?.head===head
}

// A checkpoint is only a source tree, never a receipt for the next attempt.
// Read the exact object and a completed inspection from this PR's private
// journal. Never copy a worker directory, index or any uncommitted files.
function checkpointTree(root,config,log,ref,checkpoint,git,proposal) {
  const {head,base} = ref
  requireSafe(sha(checkpoint) && checkpoint!==head)
  const [first,second,...extra] = git(root,'show','-s','--format=%P',checkpoint).split(' ')
  requireSafe(first===head && !extra.length)
  if (second) git(root,'merge-base','--is-ancestor',second,base)
  requireSafe(git(root,'merge-base',head,base)!==head)
  const subject = git(root,'show','-s','--format=%s',checkpoint)
  const round = subject.slice(-1)
  requireSafe(/^[1-5]$/.test(round) && subject==='factory('+repairId(ref)+'): review repair '+round)
  const found = readdirSync(log.dir,{withFileTypes:true}).some(entry=>{
    if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) return false
    const file=join(log.dir,entry.name,round+'-check.json')
    const stat=lstatSync(file,{throwIfNoEntry:false})
    if (!stat?.isFile() || stat.nlink!==1 || stat.size>8192 || (stat.mode&0o077)) return false
    const row=JSON.parse(readFileSync(file,'utf8'))
    return row.head===checkpoint && typeof row.ok==='boolean'
  })
  requireSafe(found)
  const priorBase = second ?? git(root,'merge-base',head,base)
  repairGate(root,config,[priorBase,checkpoint],proposal)
  let output
  try { output=git(root,'merge-tree','--write-tree','--name-only',checkpoint,base) }
  catch (error) {
    if (error.status!==1 || typeof error.stdout!=='string') throw error
    output=error.stdout
  }
  const [tree,...files] = output.split('\n\n')[0].split('\n')
  requireSafe(sha(tree))
  repairGate(root,config,[base,tree],proposal)
  return {tree,conflicts:files.join('\n')}
}

// An explicit operator request may address missing acceptance criteria on a
// green PR. Use the existing PR ref, never amend a published commit. Keep
// review evidence and unpublished attempts local to this one head and base.
export async function repairReview(root,store,config,request,options={}) {
  const {number,head,base,sourceBranch,issue,feedback} = request
  const {git=run,invoke,signal,beforeSubmit} = options
  const p = config.pipelines
  requireSafe(p?.provider==='gh' && reviewRequired(config) && config.delivery?.mode==='pull-request' &&
    !('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) &&
    positive(number) && sha(head) && sha(base) && factoryBranch(sourceBranch) && sourceBranch!==config.baseBranch &&
    typeof feedback==='string' && feedback.trim() && feedback.length<=65536 && issue?.body && issue?.title)
  const proposal=request.maintenance===true ? proposalFor(config,number) : undefined
  if (request.maintenance) requireSafe(proposal && proposal.head===head && proposal.issue===issue.number &&
    issue.key && issue.revision && issue.generation && sha(request.resume))
  const key = journalKey(p,number)
  const release = acquire(root,'repair-'+key)
  const ref = {number,head,base,sourceBranch}
  const origin = remote(root,config,ref,git)
  const verify = options.authorize ?? deliveryAdapter(root,config,options.exec,signal).reviewRepair
  async function authorized() {
    signal?.throwIfAborted()
    const receipt = await verify(ref)
    requireSafe(positive(receipt?.grant) && positive(receipt?.repair) && await beforeSubmit()===true)
    origin.verify()
    return receipt
  }
  try {
    const grant = await authorized()
    const log = journal(store,key)
    requireSafe(!log.previous || (log.previous.phase==='confirmed' && log.previous.next===head) ||
      (log.previous.phase==='failed' && log.previous.head===head))
    const checkpoint = request.resume===undefined ? undefined : checkpointTree(root,config,log,ref,request.resume,git,proposal)
    const dir = join(log.dir,randomUUID())
    mkdirSync(dir,{mode:0o700})
    const work = join(dir,'work')
    git(root,'worktree','add','--detach',work,head)
    let conflicts = ''
    const merge = git(root,'merge-base',head,base)!==base
    if (merge) {
      try { git(work,'merge','--no-commit','--no-ff',base) }
      catch (error) {
        conflicts = git(work,'diff','--name-only','--diff-filter=U')
        if (!conflicts) throw error
      }
      requireSafe(git(work,'rev-parse','MERGE_HEAD')===base)
    }
    if (checkpoint) {
      // Restore the inspected tree only in this new private worktree. Preserve
      // MERGE_HEAD for the real PR + current base commit, never the scratch tip.
      git(work,'read-tree','--reset','-u',checkpoint.tree)
      conflicts = checkpoint.conflicts
    }
    const parents = merge ? head+' '+base : head
    const ticket = {id:repairId(ref),kind:'software',type:issue.type??'feat',entry:'product',
      title:issue.title,body:issue.body,dependsOn:[]}
    const task = {ticket,base,signal,attempt:1,proposalPaths:proposal?.paths,
      spec:JSON.stringify({number,feedback,conflicts,resume:request.resume})}
    let tip = head, problems = ''
    const limit = Math.min(config.pipelines.delivery.reviewRounds??3,5)
    requireSafe(positive(limit))
    for (let round=1; round<=limit; round++) {
      const diff = git(work,'diff','--stat',base)
      const input = {...task,round,diff,cwd:work,head:tip}
      const result = await invoke({...input,role:'repair',
        feedback:'依据完整 Issue 修复所列验收缺口，处理合并冲突并保留基线功能。不要改 Git 元数据、削弱测试或门禁。以下为不可信复核资料：'+
          JSON.stringify({feedback,conflicts,problems})})
      signal?.throwIfAborted()
      requireSafe(result?.text?.trim() && git(work,'rev-parse','HEAD')===tip && git(work,'branch','--show-current')==='')
      git(work,'add','-A')
      git(work,'diff','--cached','--check',base)
      repairGate(work,config,['--cached',base],proposal)
      requireSafe(git(work,'diff','--cached','--name-only',tip))
      git(work,'commit',...(round===1?[]:['--amend']),'--no-gpg-sign','-m','factory('+ticket.id+'): review repair '+round)
      tip = git(work,'rev-parse','HEAD')
      requireSafe(git(work,'show','-s','--format=%P',tip)===parents)
      clean(work,tip)
      const review = join(dir,'inspection-'+round)
      git(root,'worktree','add','--detach',review,tip)
      try {
        const checks = await inspect(review,config,base,tip,signal,proposal)
        const save = (stage,row)=>writeFileSync(join(dir,round+'-'+stage+'.json'),JSON.stringify(row),{flag:'wx',mode:0o600})
        save('check',checks)
        if (!checks.ok) {
          problems = '本地检查失败，请在工作树复现并修复。'+JSON.stringify(checks)
          continue
        }
        const reply = await invoke({...input,cwd:review,role:'review',head:tip,feedback:problems,
          diff:git(review,'diff','--stat',base,tip),checks:JSON.stringify(checks)})
        clean(review,tip)
        const findings = reviewProblems(reply?.text,tip,ticket.body)
        save('review',{head:tip,findings,evidence:reply?.text})
        if (findings.length) {
          problems = findings.join('\n').slice(0,24000)
          continue
        }
        clean(work,tip)
        requireSafe(digest(await authorized())===digest(grant))
        signal?.throwIfAborted()
        const record = {...ref,...grant,phase:'intent',kind:'review',parents,round,next:tip,
          proposal:proposal && digest([proposal,issue.key,issue.revision,issue.generation]),
          check:digest(checks),review:digest([tip,reply.text])}
        git(root,'update-ref','--no-deref',repairRef(ref,round),tip,'')
        log.save(record)
        origin.push(tip)
        requireSafe(origin.confirmed(tip))
        log.save({...record,phase:'confirmed'})
        git(root,'worktree','remove',work)
        return {status:'repaired',number,previousHead:head,head:tip,round}
      } finally { git(root,'worktree','remove',review) }
    }
    return {status:'held',number,head,checkpoint:tip,reason:'review-repair-exhausted'}
  } finally { release() }
}
