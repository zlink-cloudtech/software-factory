import {check,positive,sha} from './delivery.mjs'

const query = `query($id:ID!){
  viewer{login}
  node(id:$id){... on PullRequest{
    headRefOid baseRefOid reviewDecision isMergeQueueEnabled isInMergeQueue
    mergeQueueEntry{id enqueuer{login}}
    reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved}}
    latestOpinionatedReviews(first:100,writersOnly:true){pageInfo{hasNextPage}
      nodes{state authorAssociation author{__typename login} commit{oid}}}
    commits(last:1){nodes{commit{oid statusCheckRollup{state}}}}
  }}
}`
const enqueue = `mutation($id:ID!,$head:GitObjectID!){
  enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){
    mergeQueueEntry{id}
  }
}`

function nodes(connection) {
  check(connection.pageInfo?.hasNextPage===false && Array.isArray(connection.nodes))
  return connection.nodes
}

// Require effective server-side protections, with no bypass for our principal.
// A green aggregate does not establish the source app of a required check.
async function protection(api,page,target,queue) {
  const rules = await page('/rules/branches/'+target)
  const reviews = rules.filter(r=>r.type==='pull_request')
  const checks = rules.filter(r=>r.type==='required_status_checks')
  const queues = rules.filter(r=>r.type==='merge_queue')
  check(reviews.length && checks.length && queue===(queues.length>0),'unprotected')
  for (const id of new Set([...reviews,...checks,...queues].map(r=>r.ruleset_id))) {
    check(positive(id),'unprotected')
    const policy = await api('/rulesets/'+id)
    check(policy.id===id && policy.target==='branch' && policy.enforcement==='active' &&
      Array.isArray(policy.bypass_actors) && !policy.bypass_actors.length,'unprotected')
  }
  const required = checks.flatMap(({parameters:p})=>{
    check((queue || p?.strict_required_status_checks_policy===true) &&
      Array.isArray(p?.required_status_checks) && p.required_status_checks.length,'unprotected')
    return p.required_status_checks
  })
  const counts = reviews.map(({parameters})=>parameters?.required_approving_review_count)
  check(counts.every(n=>Number.isSafeInteger(n) && n>=0),'unprotected')
  return {required,count:Math.max(...counts)}
}

export function github({api,page,repository,baseBranch,allowed,ownerSelfReview}) {
  const target = encodeURIComponent(baseBranch)
  async function list() {
    const pulls = await page('/pulls?state=open&base='+target)
    return pulls.filter(p=>p.labels?.some(l=>l.name==='factory:merge')).map(p=>p.number)
  }
  async function read(number) {
    const pr = await api('/pulls/'+number)
    check(pr.number===number && pr.base?.repo?.full_name===repository &&
      pr.head?.repo?.full_name===repository && pr.base.ref===baseBranch &&
      pr.head.ref && pr.head.ref!==baseBranch && sha(pr.head.sha),'identity')
    return {pr,number,head:pr.head.sha,sourceBranch:pr.head.ref,draft:pr.draft,body:pr.body===null?'':pr.body,
      labels:pr.labels?.map(l=>l.name),open:pr.state==='open' && pr.merged===false,
      mergeCommit:pr.merged===true && pr.state==='closed' ? pr.merge_commit_sha : null}
  }
  async function events(number) {
    return (await page('/issues/'+number+'/events'))
      .filter(e=>['labeled','unlabeled'].includes(e.event))
      .map(e=>({id:e.id,at:e.created_at,label:e.label?.name,actor:e.actor?.type==='User' && e.actor.login,
        added:e.event==='labeled'}))
  }
  async function graph({pr,head}) {
    check(typeof pr.node_id==='string' && pr.node_id.length)
    const {data} = await api('graphql','POST',{query,id:pr.node_id},false)
    check(data.node?.headRefOid===head && data.node.baseRefOid===pr.base.sha,'stale')
    return data
  }
  // Cancellation alone may be deliberate. Only retry a required Actions job
  // that GitHub explicitly reports never acquired a hosted runner.
  async function unassigned(item,run) {
    const {head,sourceBranch,number} = item
    if (!positive(run.id) || run.app?.slug!=='github-actions') return false
    const job = await api('/actions/jobs/'+run.id)
    if (job.id!==run.id || job.name!==run.name || job.head_sha!==head || job.head_branch!==sourceBranch ||
        job.status!=='completed' || job.conclusion!=='cancelled' || job.runner_id!==0 || job.runner_name ||
        !Array.isArray(job.steps) || job.steps.length || !positive(job.run_id) || !positive(job.run_attempt) ||
        job.check_run_url!=='https://api.github.com/repos/'+repository+'/check-runs/'+run.id) return false
    const workflow = await api('/actions/runs/'+job.run_id)
    if (workflow.id!==job.run_id || workflow.run_attempt!==job.run_attempt || workflow.event!=='pull_request' ||
        workflow.status!=='completed' || workflow.conclusion!=='failure' || workflow.head_sha!==head ||
        workflow.head_branch!==sourceBranch || workflow.head_repository?.full_name!==repository ||
        !Array.isArray(workflow.pull_requests) || !workflow.pull_requests.some(p=>p.number===number)) return false
    const notes = await page('/check-runs/'+run.id+'/annotations')
    const failures = notes.filter(n=>n.annotation_level==='failure')
    if (failures.length===1 && failures[0].path==='.github' &&
        failures[0].message==='The job was not acquired by Runner of type hosted even after multiple attempts')
      return job
  }
  async function allocationFailure(item,required) {
    const cancelled = required.filter(run=>run?.conclusion==='cancelled')
    if (!cancelled.length || cancelled.length>3 ||
        !required.every(run=>['success','cancelled'].includes(run?.conclusion))) return
    const jobs = []
    for (const run of cancelled) {
      const job = await unassigned(item,run)
      if (!job) return
      jobs.push(job)
    }
    if (jobs.length===1) return {job:jobs[0].id}
    // GitHub's batch endpoint reruns *all* failed jobs. Require the complete
    // unsuccessful set to match the verified cancellations in one attempt.
    const {run_id:id,run_attempt:attempt} = jobs[0]
    if (!jobs.every(j=>j.run_id===id && j.run_attempt===attempt)) return
    const all = await api('/actions/runs/'+id+'/jobs?filter=latest&per_page=100')
    const ids = jobs.map(j=>j.id).sort((a,b)=>a-b)
    if (!Array.isArray(all.jobs) || all.jobs.length!==all.total_count ||
        new Set(all.jobs.map(j=>j.id)).size!==all.jobs.length || new Set(ids).size!==ids.length ||
        !all.jobs.every(j=>j.run_id===id && j.head_sha===item.head && j.status==='completed' &&
          (ids.includes(j.id) ? j.conclusion==='cancelled' && j.run_attempt===attempt : j.conclusion==='success')) ||
        !ids.every(job=>all.jobs.some(j=>j.id===job))) return
    return {retryRun:id,retryJobs:ids}
  }
  // An author's COMMENTED review is an explicit factory acknowledgement.
  // Never count it towards GitHub's own approval count or infer one from a label.
  async function ownerReview(pr, head, enabled) {
    const author = pr.user?.login
    if (!enabled || !allowed?.(author) || pr.user?.type !== 'User') return false
    const owner = pr.base.repo.owner
    if (!owner?.login || owner.login !== repository.split('/')[0]) return false
    const reviews = await page('/pulls/'+pr.number+'/reviews')
    const latest = reviews.filter(r=>r.user?.login===author).at(-1)
    if (latest?.user?.type !== 'User' || latest.state !== 'COMMENTED' || latest.commit_id !== head ||
        latest.body?.trim() !== 'factory:owner-approve '+head) return false
    if (owner.type === 'User') return owner.login === author
    if (owner.type !== 'Organization') return false
    const membership = await api('orgs/'+encodeURIComponent(owner.login)+'/memberships/'+encodeURIComponent(author))
    return membership.state==='active' && membership.role==='admin' && membership.user?.login===author &&
      membership.organization?.login===owner.login
  }
  async function inspect(item) {
    const {pr,head,number} = item
    const {node,viewer} = await graph(item)
    const base = pr.base.sha, queue = node.isMergeQueueEnabled
    check(sha(base) && typeof queue==='boolean' && typeof node.isInMergeQueue==='boolean')
    check(!node.isInMergeQueue && pr.auto_merge===null,'already-queued')
    const policy = await protection(api,page,target,queue)
    const identity = {base,queue,id:pr.node_id}
    if (pr.mergeable_state==='dirty') return {...identity,problem:'conflict'}
    const {total_count,check_runs:runs} = await api('/commits/'+head+'/check-runs?filter=latest&per_page=100')
    check(Array.isArray(runs) && runs.length===total_count)
    const commit = node.commits.nodes[0]?.commit
    check(commit?.oid===head,'stale')
    const state = commit.statusCheckRollup?.state
    const required = policy.required.map(c=>{
      check(positive(c.integration_id) && typeof c.context==='string' && c.context.trim(),'unprotected')
      const matches = runs.filter(r=>r.name===c.context && r.app?.id===c.integration_id)
      if (matches.length===1 && matches[0].head_sha===head && matches[0].status==='completed')
        return matches[0]
    })
    if (state==='FAILURE' && required.some(run=>run?.conclusion==='failure')) return {...identity,problem:'ci-failed'}
    const retryTarget = await allocationFailure(item,required)
    if (retryTarget) return {...identity,problem:'infrastructure',...retryTarget}
    if (['FAILURE','ERROR'].includes(state)) return {...identity,problem:'ci-unknown'}
    if (state!=='SUCCESS' || !required.every(run=>run?.conclusion==='success'))
      return {...identity,problem:'ci-pending'}
    if (pr.mergeable_state==='behind') return {...identity,problem:'stale'}
    const reviews = nodes(node.latestOpinionatedReviews)
    check(nodes(node.reviewThreads).every(t=>t.isResolved===true) &&
      !reviews.some(r=>r.state==='CHANGES_REQUESTED') &&
      node.reviewDecision!=='CHANGES_REQUESTED','blocking-feedback')
    check(pr.user?.login && viewer?.login)
    const approvals = new Set(reviews.filter(r=>r.state==='APPROVED' && r.commit?.oid===head &&
      r.author?.__typename==='User' && r.author.login && r.author.login!==viewer.login &&
      r.author.login!==pr.user.login && ['OWNER','MEMBER','COLLABORATOR'].includes(r.authorAssociation))
      .map(r=>r.author.login))
    if (node.reviewDecision==='REVIEW_REQUIRED' || approvals.size<policy.count)
      return {...identity,problem:'native-approval'}
    check(node.reviewDecision==='APPROVED' || (policy.count===0 && node.reviewDecision===null),
      'native-approval')
    check(pr.mergeable===true && pr.mergeable_state==='clean','mergeability')
    const changes = await page('/pulls/'+number+'/files')
    check(changes.length===pr.changed_files && changes.length>0)
    const files = changes.flatMap(f=>f.status==='renamed'?[f.previous_filename,f.filename]:[f.filename])
    const lines = changes.every(f=>typeof f.patch==='string' && Number.isSafeInteger(f.changes) && f.changes>=0)
      ? changes.reduce((total,f)=>total+f.changes,0) : null
    const branch = await api('/branches/'+target)
    check(branch.name===baseBranch && branch.protected===true && branch.commit?.sha===base,'stale')
    const ownerApprovedBy = await ownerReview(pr,head,ownerSelfReview) ? pr.user.login : undefined
    return {...identity,files,lines,approved:approvals.size>0 || !!ownerApprovedBy,ownerApprovedBy,policy}
  }
  async function repairSource({sourceBranch,base,head}) {
    const repo = await api('')
    check(repo.full_name===repository && repo.default_branch && repo.default_branch!==sourceBranch,'repair-source')
    const source = await api('/branches/'+encodeURIComponent(sourceBranch))
    const branch = await api('/branches/'+target)
    check(branch.name===baseBranch && branch.protected===true && branch.commit?.sha===base,'stale')
    check(source.name===sourceBranch && source.protected===false && source.commit?.sha===head,'repair-source')
  }
  async function submit({number,queue,head,id}) {
    if (queue) {
      const result = await api('graphql','POST',{query:enqueue,id,head})
      const entry = result.data.enqueuePullRequest.mergeQueueEntry.id
      check(typeof entry==='string' && entry.length>0 && entry.length<=256)
      return entry
    }
    await api('/pulls/'+number+'/merge','PUT',{sha:head})
  }
  function unchanged({pr:a},{pr:b}) {
    return a.base.sha===b.base.sha && a.node_id===b.node_id && a.mergeable_state===b.mergeable_state &&
      a.updated_at===b.updated_at && b.auto_merge===null
  }
  async function queued(item) {
    const {node,viewer} = await graph(item)
    check(typeof node.isInMergeQueue==='boolean')
    if (!node.isInMergeQueue) return null
    const entry = node.mergeQueueEntry
    check(viewer.login && entry?.enqueuer?.login===viewer.login && typeof entry.id==='string' &&
      entry.id.length>0 && entry.id.length<=256,'queue-owner')
    return entry.id
  }
  async function cancel({pr}) {
    await api('graphql','POST',{query:`mutation($id:ID!){
      dequeuePullRequest(input:{pullRequestId:$id}){clientMutationId}
    }`,id:pr.node_id})
  }
  // The job rerun endpoint acknowledges the request without a replacement ID.
  async function retry(job,run) {
    const result = await api(run ? '/actions/runs/'+run+'/rerun-failed-jobs' : '/actions/jobs/'+job+'/rerun','POST')
    check(result && !Array.isArray(result) && typeof result==='object' && !Object.keys(result).length)
    return true
  }
  async function baseTip() {
    const branch = await api('/branches/'+target)
    check(branch.name===baseBranch && branch.protected===true && sha(branch.commit?.sha),'stale')
    return branch.commit.sha
  }
  return {list,read,events,inspect,submit,unchanged,queued,cancel,repairSource,retry,baseTip}
}
