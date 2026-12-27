// A repair is a new commit on the trusted PR branch. It never approves a
// merge. A recorded push intent can only be reconciled, never replayed.
import {execFileSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {acquire,check,checkDocuments,checkEnvironment,clean,gate} from './engine.mjs'
import {docPolicy} from './doc-policy.mjs'
import {checkGovernance} from './docs-governance.mjs'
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
      // The new commit has exactly the observed source tip as its sole parent.
      git(root,'-c','remote.origin.mirror=false','push','--no-follow-tags','--recurse-submodules=no','origin',next+':'+ref)
    },
    confirmed(next) {
      identity()
      return remoteRef(ref)===next+'\t'+ref
    }
  }
}

async function inspect(cwd,config,base,head,signal) {
  const changes = gate(cwd,config.protectedPaths ?? [],[base,head])
  const policy = docPolicy(config)
  const paired = checkDocuments(cwd,head,policy,changes,'software')
  requireSafe(!paired || paired.ok)
  if (paired || changes.some(({file})=>/^(?:[.]agents\/notes\/|docs\/)/.test(file)))
    requireSafe(checkGovernance(cwd,policy,{base,paired}).ok)
  const result = await check(cwd,config.check,config.checkTimeoutMs ?? 300000,signal,checkEnvironment([]))
  clean(cwd,head)
  return {head,ok:result.ok,code:result.code,timedOut:result.timedOut}
}

async function prepare(root,config,record,dir,save,limit,options) {
  const {invoke,signal,git=run} = options
  const {number,base,head,round:first} = record
  const id = repairId(record)
  const ticket = {id,kind:'software',type:'bug',entry:'technical',dependsOn:[],
    title:'修复工厂 PR/MR #'+number+' 的 CI 失败',body:'仅修复当前候选的失败，不得禁用检查或更改交付权限。'}
  const task = {ticket,base,attempt:first,signal,spec:JSON.stringify({number,head,reason:'ci-failed'})}
  const diff = tip=>git(root,'diff','--stat',base,tip)
  const branchless = cwd=>requireSafe(git(cwd,'branch','--show-current')==='')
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
        feedback:round===first?'CI failed':'Local verification failed'})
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
        if (!checks.ok) continue
        signal?.throwIfAborted()
        const reply = await invoke({...task,cwd:review,head:tip,role:'review',round,diff:diff(tip),checks:JSON.stringify(checks)})
        requireSafe(typeof reply?.text==='string' && reply.text.trim())
        clean(review,tip)
        branchless(review)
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
      ['intent','confirmed'].includes(prior.phase) && [1,2].includes(prior.round) && sha(prior.next) &&
      positive(prior.grant) && positive(prior.repair) &&
      [prior.check,prior.review].every(value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)))
    requireSafe(git(root,'rev-parse','--verify',repairRef(request,prior.round))===prior.next &&
      git(root,'show','-s','--format=%P',prior.next)===head &&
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
