// The tracker owns requirements. The local database owns attempts, never grants.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {storage} from './storage.mjs'
import {scheduler,workerTeams} from './scheduler.mjs'
import {serveWorkers,runWorker} from './worker.mjs'
import {acquire,developIssue,verifyRemoteCandidate} from './engine.mjs'
import {packageCandidate,acceptCandidate} from './candidate.mjs'
import {scanBacklog,readBacklogIssue,syncBacklogStatus,addMergeLabel} from './backlog.mjs'
import {repairCandidate,recoverRepair,repairReview,baselineMerge,confirmProposal} from './repair.mjs'
import {deliveryScan} from './delivery.mjs'
import {githubPR} from './pull-request.mjs'
import {gitlabPR} from './adapters/gitlab-pr.mjs'
import {deliveryAdapter,sha} from './adapters/delivery.mjs'
import {reviewRequired} from './review-gate.mjs'
import {acceptanceIdentity,acceptanceResult,readAcceptance} from './acceptance.mjs'
import {collectAcceptance,mergedAcceptanceBase,mergedAcceptanceResult} from './pr-acceptance.mjs'

function requireCondition(ok,message) { if (!ok) throw Error(message) }
const hash = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const jobId = ({issue,fence})=>'issue-'+issue.number+'-'+hash([issue.key,issue.generation,issue.revision,fence]).slice(0,20)
const git = (root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:'pipe',timeout:15000,
  env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1'}}).trim()
const agents = ['codex','dsh','orca']

export function pipelinePolicy(config) {
  const p = config.pipelines
  requireCondition(p && ['gh','glab'].includes(p.provider) && p.readiness === 'manual' &&
    typeof p.repository === 'string' && /^[\w.-]+(?:\/[\w.-]+)+$/.test(p.repository) &&
    !p.repository.split('/').some(v=>['.','..'].includes(v)) &&
    Array.isArray(p.operators) && p.operators.length && p.operators.every(v=>typeof v==='string' && /^[\w.-]+$/.test(v)),
  'Configure pipelines.provider, repository, operators and manual readiness')
  requireCondition(config.delivery?.mode==='pull-request' && typeof config.baseBranch==='string' &&
    config.baseBranch && (config.issues?.provider ?? 'gh')===p.provider,'Require matching external Issues and pull-request delivery')
  requireCondition(['none','decision','agent'].includes(p.delivery?.escalation ?? 'none'),'Unknown escalation policy')
  const interval = p.pollSeconds ?? 60
  requireCondition(Number.isInteger(interval) && interval>=5 && interval<=3600,'Invalid pollSeconds')
  return p
}

function teams(config) {
  const list = workerTeams(config.pipelines.teams ?? [{name:config.orcaTeam?.name ?? config.team ?? 'standard',
    agent:config.runner ?? 'codex',capacity:config.concurrency ?? 2}])
  requireCondition(list.every(t=>agents.includes(t.agent)) &&
    list.reduce((n,t)=>n+t.capacity,0)<=64,'Invalid team runner or capacity')
  return list
}

function brief(job) {
  return {key:job.issue.key,state:job.state,priority:job.issue.priority,reason:job.reason ?? job.issue.reason,
    fence:job.fence,team:job.team?.name,pr:job.result?.pr?.number,
    ...(job.result?.pr && {head:job.result.pr.head,revision:job.issue.revision})}
}

export function control(root,config,options={}) {
  requireCondition(!('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env),'Workers cannot start a control plane')
  const p = pipelinePolicy(config)
  const store = storage(root,{create:true})
  requireCondition(store.provider==='sqlite','Back up and migrate legacy storage first')
  const queue = scheduler(store)
  const {signal,readConfig,invokeFor} = options
  const version = hash(config)
  function unchanged() {
    signal?.throwIfAborted()
    if (readConfig && hash(readConfig())!==version) throw Error('Configuration changed. Restart the scheduler.')
    return true
  }
  const base = ()=>git(root,'rev-parse','--verify','refs/heads/'+config.baseBranch)
  const prefix = p.provider+':'+p.repository.toLowerCase()+'#'
  const jobs = ()=>queue.list().filter(j=>j.issue.key.startsWith(prefix))
  const api = {signal,exec:options.exec}
  const sync = (issue,status)=>(options.sync ?? syncBacklogStatus)(root,config,issue,status,api)
  async function fresh(issue) {
    unchanged()
    const live = await (options.read ?? readBacklogIssue)(root,config,issue.number,api)
    return live.ready===true && live.key===issue.key && live.revision===issue.revision &&
      live.generation===issue.generation && unchanged()
  }
  async function timed(pipeline,stage,fn) {
    const start = performance.now()
    let ok = false
    try {
      const result = await fn()
      ok = true
      return result
    } finally {
      config.telemetry?.record({pipeline,stage,ok,durationMs:performance.now()-start})
    }
  }

  async function scan() {
    return timed('development','scan',async()=>{
      unchanged()
      const rows = await (options.scan ?? scanBacklog)(root,config,api)
      const current = new Set(rows.map(issue=>issue.key))
      const source = base()
      const previous = new Map(jobs().map(j=>[j.issue.key,j]))
      for (const issue of rows) {
        const old = previous.get(issue.key)
        if (old?.result?.pr && issue.closed) continue // delivery will verify and close this generation
        queue.upsert({...issue,base:source})
      }
      for (const job of jobs()) {
        if (!current.has(job.issue.key) && ['queued','leased','candidate'].includes(job.state)) {
          const live = await (options.read ?? readBacklogIssue)(root,config,job.issue.number,api)
          if (!live.ready && !(live.closed && job.result?.pr)) queue.upsert({...live,base:source})
        }
      }
      config.telemetry?.record({pipeline:'development',stage:'queue',depth:jobs().filter(j=>j.state==='queued').length})
      return jobs().map(brief)
    })
  }

  async function beforeClaim(lease) {
    return timed('development','claim',async()=>{
      requireCondition(lease.issue.base===base() && await fresh(lease.issue),'Stale Issue or base')
      await sync(lease.issue,'in-progress')
    })
  }

  async function execute(lease,abort) {
    const {issue,team} = lease
    const allowed = teams(config).find(t=>t.name===team.name && t.agent===team.agent)
    requireCondition(allowed && issue.key===prefix+issue.number && issue.base===base() && unchanged(),'Unexpected assignment')
    const settings = {...config,runner:team.agent,runners:{}}
    if (team.agent==='orca') requireCondition(config.orcaTeam?.name===team.name,'Wrong Orca team binding')
    const invoke = invokeFor(settings,team)
    const id = jobId(lease)
    const proof = await developIssue(root,settings,invoke,{issue,id,base:issue.base,signal:abort})
    abort?.throwIfAborted()
    return {...proof,...packageCandidate(root,proof)}
  }

  // Single host uses exactly the same capability matching and fencing as HTTP.
  const active = new Set()
  async function build(lease) {
    const stop = new AbortController()
    const abort = signal ? AbortSignal.any([signal,stop.signal]) : stop.signal
    const renew = setInterval(()=>{
      try { queue.heartbeat('local',lease.token) } catch { stop.abort() }
    },15000)
    try {
      await beforeClaim(lease)
      const result = await timed('development','dispatch',()=>execute(lease,abort))
      abort.throwIfAborted()
      queue.complete('local',lease.token,result)
    } catch {
      try { queue.quarantine('local',lease.token) } catch { /* stale token */ }
      if (!abort.aborted) await sync(lease.issue,'blocked').catch(()=>{})
    } finally { clearInterval(renew) }
  }
  function fill() {
    unchanged()
    const local = teams(config)
    queue.register({id:'local',teams:local})
    while (active.size<local.reduce((n,t)=>n+t.capacity,0)) {
      const lease = queue.claim('local',base())
      if (!lease) break
      const pending = build(lease).finally(()=>active.delete(pending))
      active.add(pending)
    }
  }

  async function publish(job) {
    const {result,issue,fence} = job
    const id = jobId(job)
    const valid = ()=>jobs().some(j=>j.issue.key===issue.key && j.state==='candidate' && j.fence===fence)
    requireCondition(result.id===id && [result.check,result.review].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)),
      'Missing independent check receipts')
    requireCondition(valid() && await fresh(issue) && valid(),'Stale authorization')
    const item = {id,head:result.head,prBase:issue.base}
    let pr = result.pr
    if (!pr) {
      requireCondition(base()===issue.base,'Rebuild against latest base')
      acceptCandidate(root,result,{id,base:issue.base,protectedPaths:config.protectedPaths ?? []})
      if (job.workerId!=='local') {
        try {
          const {team} = job
          requireCondition(teams(config).some(t=>t.name===team.name && t.agent===team.agent),'Untrusted team')
          const settings = {...config,runner:team.agent,runners:{}}
          if (team.agent==='orca') requireCondition(config.orcaTeam?.name===team.name,'Unexpected Orca team')
          await timed('development','verify',()=>verifyRemoteCandidate(root,settings,invokeFor(settings,team),
            {id,issue,head:result.head,signal}))
        } catch {
          queue.hold(issue.key,fence)
          throw Error('Coordinator verification failed')
        }
        requireCondition(await fresh(issue) && valid() && base()===issue.base,'Stale remote result')
      }
      const driver = options.publish ?? (p.provider==='gh'?githubPR:gitlabPR)
      const receipt = driver({action:'open',cwd:root,item,baseBranch:config.baseBranch})
      pr = {...receipt,head:item.head}
      queue.attach(issue.key,fence,pr)
    }
    const branch = 'factory/'+id+'-'+item.head.slice(0,12)
    requireCondition(await fresh(issue) && valid(),'Authorization changed')
    await (options.label ?? addMergeLabel)(root,config,{...pr,branch},api)
    await sync(issue,'in-review')
    queue.markPublished(issue.key,fence)
  }

  async function publications() {
    const errors = []
    for (const job of jobs().filter(j=>j.state==='candidate')) {
      if (job.result?.pr?.published) continue
      try {
        await timed('development','publish',()=>publish(job))
      }
      catch { errors.push({key:job.issue.key,status:'publication-held'}) }
    }
    return errors
  }

  async function repair(number,head,feedback,resume,maintenance) {
    const job = jobs().find(j=>j.state==='candidate' && j.result?.pr?.published &&
      j.result.pr.number===number && j.result.pr.head===head)
    requireCondition(job && await fresh(job.issue),'Expected the current published Issue, PR and head')
    const target=base()
    const sourceBranch='factory/'+jobId(job)+'-'+job.result.head.slice(0,12)
    const settings = {...config,runner:job.team.agent}
    const result = await repairReview(root,store,config,{number,head,base:target,sourceBranch,issue:job.issue,feedback,resume,maintenance},
      {...api,invoke:invokeFor(settings,job.team),beforeSubmit:async()=>await fresh(job.issue) && target===base() &&
        jobs().some(j=>j.state==='candidate' && j.issue.key===job.issue.key && j.fence===job.fence &&
          j.result?.pr?.number===number && j.result.pr.head===head)})
    if (result.status==='repaired') queue.repaired(job.issue.key,job.fence,head,result.head)
    return result
  }

  const branchFor = job=>'factory/'+jobId(job)+'-'+job.result.head.slice(0,12)
  const trackedJob = number=>jobs().find(job=>job.result?.pr?.number===number)
  function scope(job,ref) {
    return acceptanceIdentity(config,job.issue,{...ref,sourceBranch:branchFor(job),fence:job.fence})
  }
  async function accept(number,head,target,revision,details={}) {
    requireCondition(reviewRequired(config) && sha(head) && sha(target),'Expected structured acceptance, exact head and base')
    const unlock = acquire(root,'acceptance-'+number)
    try {
      const job = trackedJob(number)
      requireCondition(job?.state==='candidate' && job.result.pr.published && job.result.pr.head===head &&
        job.issue.revision===revision,'Expected the current PR head and Issue revision')
      const sourceBranch = branchFor(job)
      const adapter = options.acceptanceRemote ?? deliveryAdapter(root,config,api.exec,signal)
      const actor = details.verified?.length ? await adapter.operatorIdentity() : undefined
      requireCondition(!details.verified?.length || (actor &&
        p.operators.some(operator=>operator.toLowerCase()===actor.toLowerCase())),'Manual acceptance requires a project operator')
      async function verify() {
        unchanged()
        const remote = await adapter.read(number)
        requireCondition(remote.head===head && remote.sourceBranch===sourceBranch,'PR source or head changed')
        if (remote.open) {
          requireCondition(await adapter.baseTip()===target && base()===target && await fresh(job.issue),
            'Issue or base changed. Sync the protected base and confirm readiness.')
        } else {
          requireCondition(sha(remote.mergeCommit),'PR closed without a verified merge')
          git(root,'merge-base','--is-ancestor',remote.mergeCommit,base())
          requireCondition(mergedAcceptanceBase(root,{head,mergeCommit:remote.mergeCommit})===target,
            'Use the first parent of the verified merge as the acceptance base')
          const live = await (options.read ?? readBacklogIssue)(root,config,job.issue.number,api)
          requireCondition(live?.key===job.issue.key && live.revision===revision &&
            (live.closed || (live.ready && live.generation===job.issue.generation)),'Issue revision or readiness changed')
        }
        const current = trackedJob(number)
        requireCondition(current?.state==='candidate' && current.fence===job.fence && current.result.pr.head===head &&
          unchanged(),'Assignment changed')
        return remote.open ? null : remote.mergeCommit
      }
      const expectedMerge = await verify()
      const ref = {number,head,base:target,mergeCommit:expectedMerge}
      const identity = scope(job,ref)
      const result = await collectAcceptance(root,store,config,identity,ref,{...details,actor,signal,
        revalidate:async()=>{
          requireCondition(await verify()===expectedMerge,'PR merge state changed')
          if (actor) requireCondition(await adapter.operatorIdentity()===actor,'Manual acceptance operator changed')
        }})
      return {number,head,base:target,revision,...result}
    } finally { unlock() }
  }

  async function deliver() {
    requireCondition(config.delivery.autoMerge===true,'Explicit delivery.autoMerge opt-in required')
    unchanged()
    async function beforeSubmit({number,head,sourceBranch,base:target,queued}) {
      unchanged()
      if (!queued && target && target!==base()) return false
      const linked = trackedJob(number)
      if (!linked) return !queue.ownedPR(number,prefix) && !sourceBranch?.startsWith('factory/issue-')
      const previous = linked.result.pr.head
      if (linked.state==='candidate' && previous!==head && sourceBranch && target) {
        const recovered = recoverRepair(root,store,config,{number,head:previous,base:target,sourceBranch},{signal})
        if ((recovered?.head!==head || recovered.previousHead!==previous) &&
            !baselineMerge(root,previous,head,target)) return false
        queue.repaired(linked.issue.key,linked.fence,previous,head)
        linked.result.pr.head = head
      }
      return linked.state==='candidate' && linked.result.pr.head===head && await fresh(linked.issue) &&
        jobs().some(j=>j.issue.key===linked.issue.key && j.state==='candidate' && j.fence===linked.fence)
    }
    async function acceptance(ref,{collect=false}={}) {
      const job = trackedJob(ref.number)
      if (!job) return
      if (job.state!=='candidate' || !job.result.pr.published || job.result.pr.head!==ref.head ||
          branchFor(job)!==ref.sourceBranch || ref.base!==base())
        return {status:'blocked',reason:'acceptance-stale'}
      try {
        const identity = scope(job,ref)
        let receipt=readAcceptance(store,identity)
        if ((!receipt || receipt.collecting===true) && collect && identity.commands.size) {
          await accept(ref.number,ref.head,ref.base,job.issue.revision)
          receipt=readAcceptance(store,identity)
        }
        const result=acceptanceResult(receipt,identity.ids)
        if (result.status==='verified' && (ref.queue || ref.queued))
          return {status:'needs-human',reason:'acceptance-merge-queue'}
        return {...result,revision:job.issue.revision}
      } catch { return {status:'blocked',reason:'acceptance-invalid'} }
    }
    const release = acquire(root,'pipeline-delivery')
    try {
      const tracked = jobs().filter(j=>j.state==='candidate' && j.result?.pr).map(j=>({
        number:j.result.pr.number,head:j.result.pr.head,
        sourceBranch:branchFor(j)
      }))
      const rows = await timed('delivery','scan',()=> (options.deliver ?? deliveryScan)(root,store,config,
        {...api,tracked,escalate:options.escalate,beforeWrite:unchanged,beforeSubmit,
          ...(reviewRequired(config) && {acceptance,
            lockAcceptance:number=>trackedJob(number) && acquire(root,'acceptance-'+number)}),
          confirmProposal(item) {
            const job=jobs().find(j=>j.state==='candidate' && j.result?.pr?.published &&
              j.result.pr.number===item.number && j.result.pr.head===item.head)
            unchanged()
            return !!job && confirmProposal(root,store,config,item,job.issue,{signal})
          },
          acceptBaseline(expected,remote) {
            const job=jobs().find(j=>j.state==='candidate' && j.result?.pr?.number===expected.number &&
              j.result.pr.head===expected.head)
            unchanged()
            if (!job || !baselineMerge(root,expected.head,remote.head,base())) return false
            git(root,'merge-base','--is-ancestor',remote.mergeCommit,base())
            git(root,'merge-base','--is-ancestor',remote.head,remote.mergeCommit)
            queue.repaired(job.issue.key,job.fence,expected.head,remote.head)
            return true
          }}))
      for (const row of rows) {
        config.telemetry?.record({pipeline:'delivery',stage:row.status==='merged'?'merge':'gate',
          ok:!['blocked','needs-human'].includes(row.status)})
        if (row.repair==='authorized' && row.reason==='ci-failed' && invokeFor) {
          const owner = jobs().find(j=>j.state==='candidate' && j.result.pr?.published &&
            j.result.pr.number===row.number && j.result.pr.head===row.head)
          if (!owner || row.sourceBranch!=='factory/'+jobId(owner)+'-'+owner.result.head.slice(0,12)) continue
          const fixed = await timed('development','repair',()=>repairCandidate(root,store,config,row,
            {...api,issue:owner.issue,invoke:invokeFor({...config,runner:owner.team.agent,runners:{}},owner.team),beforeWrite:unchanged,beforeSubmit}))
          if (fixed.status==='repaired') queue.repaired(owner.issue.key,owner.fence,fixed.previousHead,fixed.head)
          row.repairStatus = fixed.status
        }
        if (row.status!=='merged' || !/^[0-9a-f]{40}$/.test(row.mergeCommit)) continue
        const job = jobs().find(j=>j.state==='candidate' && j.result.pr?.number===row.number && j.result.pr.head===row.head)
        if (!job) continue
        let unlockAcceptance
        try {
          unchanged()
          // A remote merge cannot unblock dependent builds on an older local base.
          try { git(root,'merge-base','--is-ancestor',row.mergeCommit,base()) }
          catch { row.sync='awaiting-base'; continue }
          if (reviewRequired(config)) {
            try {
              unlockAcceptance=acquire(root,'acceptance-'+row.number)
              const target=mergedAcceptanceBase(root,row)
              const identity=scope(job,{...row,base:target})
              let receipt=readAcceptance(store,identity)
              // A fast-forward confirmed from a submission journal can also
              // be checked after merge using the actual commit parent.
              if (!receipt && row.head===row.mergeCommit && row.base) {
                const fallback=scope(job,{...row,base:mergedAcceptanceBase(root,{...row,base:undefined})})
                receipt=readAcceptance(store,fallback)
              }
              const result=mergedAcceptanceResult(root,receipt,identity,row.mergeCommit)
              if (result.status!=='verified') { row.sync='awaiting-acceptance'; row.acceptance={base:target,revision:job.issue.revision,...result}; continue }
            } catch { row.sync='awaiting-acceptance'; row.acceptance={reason:'acceptance-invalid'}; continue }
          }
          await sync(job.issue,'merged')
          queue.reconcile(job.issue.key,'done',job.fence)
        } catch { row.sync='pending' }
        finally { unlockAcceptance?.() }
      }
      return rows
    } finally { release() }
  }

  async function start({remote,once=false,local=true,report=()=>{}}={}) {
    const release = acquire(root,'pipeline-scheduler')
    let server
    const period = (p.pollSeconds ?? 60)*1000
    const wait = ms=>sleep(ms,undefined,{signal}).catch(()=>{})
    async function loop(action,ms) {
      do {
        try { await action() } catch {
          if (once) throw Error('Pipeline operation failed')
          if (!signal?.aborted) report({state:'paused',operation:action.name})
        }
        void config.telemetry?.flush()
        if (once || signal?.aborted) break
        await wait(ms)
      } while (!signal?.aborted)
    }
    async function dispatch() {
      if (local) fill()
      if (once) await Promise.all(active)
      for (const error of await publications()) report(error)
    }
    try {
      if (once) await scan()
      if (remote) server = await serveWorkers({...queue,claim:id=>queue.claim(id,base())},{...remote,beforeClaim})
      if (server) report({listening:server.address().port})
      if (once) await dispatch()
      else await Promise.all([loop(scan,period),loop(dispatch,3000),
        ...(config.delivery.autoMerge ? [loop(async function delivery(){report(await deliver())},period)] : [])])
      return jobs().map(brief)
    } finally {
      server?.close()
      server?.closeAllConnections()
      await Promise.allSettled(active)
      release()
    }
  }
  return {scan,deliver,repair,accept,start,status:()=>jobs().map(brief),
    scanOnce:async()=>{const unlock=acquire(root,'pipeline-scheduler');try{return await scan()}finally{unlock()}},
    connect:args=>runWorker({...args,signal,execute}),
    reconcile(key,action,fence) {
      const unlock = acquire(root,'pipeline-scheduler')
      try {
        requireCondition(key.startsWith(prefix) && ['retry','cancel'].includes(action),'Invalid recovery')
        return brief(queue.reconcile(key,action,fence))
      } finally { unlock() }
    }}
}
