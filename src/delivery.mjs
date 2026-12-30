import fs from 'node:fs'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {approvalAdvice,approvalPolicy,isSafeApprovalModel} from './approval.mjs'
import {proposalFor,restrictedFiles} from './adapters/maintenance.mjs'
import {mergePolicy,assessMerge} from './merge-policy.mjs'
import {deliveryAdapter,DeliveryHold,check,positive,sha} from './adapters/delivery.mjs'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function save(file,data) {
  const tmp = file+'.'+randomUUID()
  fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx',flush:true})
  try { fs.renameSync(tmp,file) } finally { fs.rmSync(tmp,{force:true}) }
}
function read(file) {
  const stat = fs.lstatSync(file,{throwIfNoEntry:false})
  if (!stat) return
  check(stat.isFile() && stat.size<=8192,'invalid-receipt')
  return JSON.parse(fs.readFileSync(file,'utf8'))
}

// Only this module can combine deterministic gates and additional review.
// The advisory providers never receive repository identity or candidate text.
async function review(dir,config,candidate,options) {
  const {files,lines,number,head,base,policy,queue} = candidate
  const restricted = restrictedFiles(config,files)
  if (restricted.length) {
    const proposal=proposalFor(config,number)
    check(proposal && restricted.every(file=>proposal.paths.includes(file)) &&
      await options.confirmProposal?.(candidate)===true,'protected-path')
    check(candidate.ownerApprovedBy===proposal.owner,'native-approval')
    return {requiresHuman:true,reason:'maintenance-proposal'}
  }
  const merge = mergePolicy(config)
  const risk = assessMerge({...merge,mode:'risk-based'},{files,lines})
  if (merge.mode==='manual' || risk.needsHuman)
    return {requiresHuman:true,reason:risk.reasons[0]??'manual-mode'}
  const {escalation='none',threshold=0.5} = config.pipelines.delivery??{}
  if (escalation==='none') return {requiresHuman:false}
  check(['decision','agent'].includes(escalation) && Number.isFinite(threshold) &&
    threshold>=0 && threshold<=1,'configuration')
  const summary = {files:files.length,lines,binary:false,highRiskPath:false,largeChange:false,
    manualMode:false,explicitHuman:false,checksPassed:true}
  const key = digest([1,number,head,base,policy,queue,merge,config.protectedPaths,
    escalation,threshold,config.approval,summary])
  const file = join(dir,'review-'+key+'.json')
  const previous = read(file)
  if (previous!==undefined) {
    check(previous?.key===key && typeof previous.requiresHuman==='boolean' &&
      ['escalation','unavailable'].includes(previous.reason),'invalid-receipt')
    return {requiresHuman:previous.requiresHuman,reason:previous.reason}
  }
  // Persist a conservative result before the call. A crash, timeout or bad
  // response cannot turn the next tick into another draw.
  const fallback = {requiresHuman:true,reason:'unavailable'}
  save(file,{key,...fallback})
  let result
  const started = performance.now()
  try {
    if (escalation==='agent') {
      const advice = await options.escalate(summary)
      if (typeof advice?.requiresHuman!=='boolean') return fallback
      result = {requiresHuman:advice.requiresHuman}
    } else {
      const policy = approvalPolicy(config)
      if (!policy) return fallback
      const {probability,model} = await (options.advice??approvalAdvice)(policy,summary)
      if (!Number.isFinite(probability) || probability<0 || probability>1) return fallback
      result = {probability,requiresHuman:probability>=threshold,requested:policy.model,
        ...(typeof model==='string' && isSafeApprovalModel(model) ? {model} : {})}
    }
  } catch { return fallback }
  finally {
    config.telemetry?.record({pipeline:'delivery',stage:'decision',ok:!!result,durationMs:performance.now()-started})
  }
  save(file,{key,...result,durationMs:Math.round(performance.now()-started),reason:'escalation'})
  return {requiresHuman:result.requiresHuman,reason:'escalation'}
}

function failure(error) {
  const reason = error instanceof DeliveryHold ? error.message : 'incomplete-evidence'
  return {status:reason==='native-approval'?'needs-human':'blocked',reason}
}

async function beforeWrite(options) {
  check(await options.beforeWrite?.()!==false,'policy-changed')
  options.signal?.throwIfAborted()
}
async function verify(adapter,options,ref,item,{merging=false}={}) {
  check(await options.beforeSubmit?.({...ref,sourceBranch:item.sourceBranch})!==false,'authorization')
  check(digest(await adapter.inspect(ref.number))===digest(item),'stale')
  // The Issue may have lost its grant or fence during the platform reads.
  check(await options.beforeSubmit?.({...ref,sourceBranch:item.sourceBranch})!==false,'authorization')
  if (merging) {
    const acceptance = await options.acceptance?.({...ref,queue:item.queue,sourceBranch:item.sourceBranch})
    check(!acceptance || acceptance.status==='verified',acceptance?.reason)
  }
  await beforeWrite(options)
}

async function retry(dir,adapter,options,ref,item) {
  const file = join(dir,'retry-'+digest([ref.number,ref.head])+'.json')
  const jobs = read(file)??[]
  check(Array.isArray(jobs) && jobs.every(positive),'invalid-receipt')
  const pending = item.retryJobs ?? [item.job]
  check(pending.length && pending.every(positive))
  if (pending.some(id=>jobs.includes(id))) return {...ref,status:'reconciling',reason:'retry-unconfirmed'}
  if (jobs.length+pending.length>3) return {...ref,status:'needs-human',reason:'retry-limit'}
  await verify(adapter,options,ref,item)
  save(file,[...jobs,...pending])
  try {
    check(await adapter.retry(item.job,item.retryRun)===true)
    return {...ref,status:'waiting',reason:'infrastructure',attempt:jobs.length+1}
  } catch { return {...ref,status:'reconciling',reason:'retry-unconfirmed'} }
}

function confirmed(remote,{number,head,sourceBranch}) {
  // adapter.read has already verified the project and configured target.
  check(remote.number===number && remote.head===head && remote.sourceBranch===sourceBranch &&
    !remote.open && sha(remote.mergeCommit),'unconfirmed-merge')
  return {number,head,status:'merged',mergeCommit:remote.mergeCommit}
}

async function reconcile(adapter,file,entry,options,policy,tracked) {
  const {number,head,base,queue} = entry
  check(positive(number) && sha(head) && sha(base) && typeof queue==='boolean','invalid-receipt')
  const ref = {number,head,base}
  if (sha(entry.mergeCommit)) {
    if (tracked) {
      check(head===tracked.head,'stale')
      if (entry.source) check(entry.source===digest(tracked.sourceBranch),'identity')
      else check(confirmed(await adapter.read(number),tracked).mergeCommit===entry.mergeCommit,'stale')
    }
    return {...ref,status:'merged',mergeCommit:entry.mergeCommit}
  }
  const remote = await adapter.read(number)
  function merged(result) {
    if (tracked) confirmed(result,tracked)
    check(result.head===head && (!entry.source || entry.source===digest(result.sourceBranch)),'stale')
    save(file,{...entry,mergeCommit:result.mergeCommit})
    return {...ref,status:'merged',mergeCommit:result.mergeCommit}
  }
  if (sha(remote.mergeCommit)) return merged(remote)
  const grant = await adapter.grant(remote)
  const authorized = remote.head===head && grant===entry.grant &&
    entry.snapshot===digest([policy,remote.body,remote.sourceBranch])
  const id = queue && remote.open && await adapter.queued(remote)
  if (id) {
    check(entry.id ? entry.id===id : remote.head===head,'queue-owner')
    if (!entry.id) {
      entry.id=id
      save(file,entry)
    }
    if (!entry.cancel && authorized && await options.beforeSubmit?.({...ref,sourceBranch:remote.sourceBranch,queued:true})!==false) {
      try {
        const acceptance = await options.acceptance?.({...ref,sourceBranch:remote.sourceBranch,queued:true})
        if (!acceptance || acceptance.status==='verified') return {...ref,status:'queued'}
      } catch { /* A previously queued request requires current evidence as well. */ }
    }
    if (!entry.cancel) {
      await beforeWrite(options)
      entry.cancel=true
      save(file,entry)
      try { await adapter.cancel(remote) } catch { /* verify against the current entry */ }
    }
    const current = await adapter.read(number)
    if (sha(current.mergeCommit)) return merged(current)
    if (await adapter.queued(current))
      return {...ref,status:'needs-human',reason:'cancel-unconfirmed'}
  }
  if (entry.cancel || !authorized || entry.id) {
    // Keep an ambiguous intent across draft toggles, label removal or queue
    // ejection. Only a different head or a fresh grant may rearm submission.
    if (remote.head!==head || (grant && grant!==entry.grant))
      fs.renameSync(file,file+'.'+randomUUID())
    return {...ref,status:'blocked',reason:entry.cancel?'cancelled':authorized?'queue-removed':'label-revoked'}
  }
  return {...ref,status:'reconciling',reason:'write-unconfirmed'}
}

async function repairRequest(item,options) {
  const {number,head,base,sourceBranch,problem:reason,grant,repair} = item
  check(positive(grant) && positive(repair) && ['ci-failed','conflict'].includes(reason),'repair-authorization')
  const request = {number,head,base,sourceBranch,reason}
  check(await options.beforeSubmit?.({...request})!==false,'authorization')
  options.signal?.throwIfAborted()
  return options.includeGrants ? {...request,grant,repair} : request
}

// Read-only handoff. Re-fetch both label histories and both branch tips. Do
// not resubmit a merge, retry CI, call an advisor, or rely on scan receipts.
export async function verifyRepair(root,config,expected,options={}) {
  check(!('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env),'worker')
  const {number,head,base} = expected
  check(positive(number) && sha(head) && sha(base),'repair-reference')
  const adapter = deliveryAdapter(root,config,options.exec,options.signal)
  const item = await adapter.inspect(number)
  check(head===item.head && base===item.base &&
    (expected.sourceBranch===undefined || expected.sourceBranch===item.sourceBranch) &&
    (expected.reason===undefined || expected.reason===item.problem) &&
    (expected.grant===undefined || expected.grant===item.grant) &&
    (expected.repair===undefined || expected.repair==='authorized' || expected.repair===item.repair),'stale')
  return repairRequest(item,options)
}

// Called under the project worker lock. Journal intent before a remote write.
// A timed-out mutation is never retried blindly or downgraded to direct merge.
export async function deliveryScan(root,store,config,options={}) {
  check(!('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env),'worker')
  const {provider,repository} = config.pipelines
  const adapter = deliveryAdapter(root,config,options.exec,options.signal)
  const policy = digest([config.merge,config.protectedPaths,config.approval,config.pipelines.delivery,
    config.pipelines.operators])
  const dir = join(store.dir,'delivery-'+digest([provider,repository,config.baseBranch]))
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  check(fs.lstatSync(dir).isDirectory(),'invalid-storage')
  const rows = [], seen = new Set(), tracked = new Map()
  for (const item of options.tracked??[]) {
    check(positive(item?.number) && sha(item.head) && typeof item.sourceBranch==='string' &&
      item.sourceBranch && !tracked.has(item.number),'invalid-tracked-pr')
    tracked.set(item.number,item)
  }
  let serial = false
  for (const name of fs.readdirSync(dir)) {
    const match = /^submit-(\d+)\.json$/.exec(name)
    if (!match) continue
    const number = Number(match[1]),file = join(dir,name)
    try {
      const entry = read(file)
      check(entry.number===number,'invalid-receipt')
      const row = await reconcile(adapter,file,entry,options,policy,tracked.get(number))
      if (!entry.queue && row.status==='reconciling') serial=true
      rows.push(row)
    } catch (error) {
      serial=true
      rows.push({number,...failure(error)})
    }
    seen.add(number)
  }
  const numbers = new Set()
  try { for (const number of await adapter.list()) numbers.add(number) }
  catch (error) { rows.push(failure(error)) }
  // A manual merge disappears from the open list without a local write
  // journal. Query only known receipts and never submit from this path.
  for (const [number,expected] of tracked) {
    if (seen.has(number) || numbers.has(number)) continue
    try {
      const remote = await adapter.read(number)
      if (!remote.open) {
        if (remote.head!==expected.head && remote.sourceBranch===expected.sourceBranch && sha(remote.mergeCommit) &&
            await options.acceptBaseline?.(expected,remote)) expected.head=remote.head
        rows.push(confirmed(remote,expected))
      }
    } catch (error) { rows.push({number,...failure(error)}) }
  }
  for (const number of numbers) {
    if (!positive(number) || seen.has(number)) continue
    seen.add(number)
    const ref = {number}
    try {
      const item = await adapter.inspect(number)
      const expected = tracked.get(number)
      if (expected) check(expected.sourceBranch===item.sourceBranch,'identity')
      const {head,base,queue,problem} = item
      Object.assign(ref,{head,base})
      if (problem==='infrastructure') {
        rows.push(await retry(dir,adapter,options,ref,item))
        continue
      }
      if (item.repair && ['ci-failed','conflict'].includes(problem)) {
        rows.push({...await repairRequest(item,options),repair:'authorized',status:'blocked'})
        continue
      }
      if (problem) {
        const repairable = ['conflict','ci-failed','stale','ci-unknown'].includes(problem)
        rows.push({...ref,reason:problem,status:repairable?'blocked':
          problem==='native-approval'?'needs-human':'waiting',
          ...(repairable?{repair:'suggested'}:{})})
        continue
      }
      check(queue || !serial,'serial-busy')
      // Authorization can reconcile a legitimate new head. Acceptance is a
      // separate requirement, with no dependency from repair or CI retry.
      if (options.acceptance) {
        check(await options.beforeSubmit?.({...ref,sourceBranch:item.sourceBranch})!==false,'authorization')
        const acceptance = await options.acceptance({...ref,queue,sourceBranch:item.sourceBranch},{collect:true})
        if (acceptance && acceptance.status!=='verified') {
          rows.push({...ref,...acceptance})
          continue
        }
      }
      const risk = await review(dir,config,item,options)
      if (risk.requiresHuman && !item.approved) {
        rows.push({...ref,status:'needs-human',reason:risk.reason})
        continue
      }
      const file = join(dir,'submit-'+number+'.json')
      const entry = {...ref,queue,grant:item.grant,source:digest(item.sourceBranch),snapshot:digest([policy,item.body,item.sourceBranch])}
      const unlock = options.lockAcceptance?.(number)
      try {
        await verify(adapter,options,ref,item,{merging:true})
        save(file,entry)
        if (!queue) serial=true
        try { entry.id=await adapter.submit(item) } catch { /* reconcile even on transport failure */ }
        if (entry.id) save(file,entry)
      } finally { unlock?.() }
      rows.push(await reconcile(adapter,file,entry,options,policy,tracked.get(number)))
    } catch (error) { rows.push({...ref,...failure(error)}) }
  }
  return rows
}
