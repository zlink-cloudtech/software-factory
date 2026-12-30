import {check,positive,sha} from './delivery.mjs'

function diffStats(changes) {
  const files = []
  let lines = 0
  for (const change of changes) {
    files.push(change.new_path)
    if (change.renamed_file) files.push(change.old_path)
    if (change.collapsed || change.too_large || !change.diff?.startsWith('@@')) lines = null
    else if (lines!==null) lines += change.diff.match(/^[+-]/gm)?.length ?? 0
  }
  return {files,lines}
}

export function gitlab({api,page,repository,baseBranch,allowed}) {
  const target = encodeURIComponent(baseBranch)
  const project = async () => {
    const data = await api('')
    check(data.path_with_namespace===repository && positive(data.id),'identity')
    return data
  }
  async function list() {
    return (await page('/merge_requests?state=opened&labels=factory%3Amerge&target_branch='+target))
      .map(mr=>mr.iid)
  }
  async function read(number) {
    const mr = await api('/merge_requests/'+number)
    const repo = await project()
    check(mr.iid===number && mr.source_project_id===repo.id && mr.target_project_id===repo.id &&
      mr.target_branch===baseBranch && mr.source_branch && mr.source_branch!==baseBranch &&
      sha(mr.sha),'identity')
    return {number,repo,mr,sourceBranch:mr.source_branch,open:mr.state==='opened',draft:mr.draft,body:mr.description===null?'':mr.description,
      head:mr.sha,labels:mr.labels,mergeCommit:mr.state==='merged' && mr.merged_at
        ? mr.merge_commit_sha ?? mr.squash_commit_sha ?? (repo.merge_method==='ff' ? mr.sha : null) : null}
  }
  async function events(number) {
    return (await page('/merge_requests/'+number+'/resource_label_events'))
      .map(e=>({id:e.id,at:e.created_at,label:e.label?.name,actor:e.user?.state==='active' && e.user.username,
        added:e.action==='add',userId:e.user?.id,bot:e.user?.bot}))
  }
  async function operator({actor,userId,bot}) {
    if (bot!==undefined) return bot===false
    if (!positive(userId)) return false
    const user = await api('users/'+userId)
    return user.id===userId && user.username===actor && user.state==='active' && user.bot===false
  }
  async function queued({number,repo}) {
    if (repo.merge_trains_enabled===false) return null
    check(repo.merge_trains_enabled===true)
    const entry = (await page('/merge_trains/'+target+'?scope=active')).find(t=>t.merge_request?.iid===number)
    if (!entry) return null
    check(positive(entry.id) && positive(entry.user?.id) && (await api('user')).id===entry.user.id,'queue-owner')
    return entry.id
  }
  async function inspect(item) {
    const {mr,number,repo,head} = item
    const path = '/merge_requests/'+number
    const branch = await api('/repository/branches/'+target)
    const base = branch.commit?.id, queue = repo.merge_trains_enabled
    check(typeof queue==='boolean' && (queue || repo.merge_method==='ff') &&
      branch.protected===true && branch.name===baseBranch && sha(base) &&
      repo.only_allow_merge_if_pipeline_succeeds===true && repo.allow_merge_on_skipped_pipeline===false &&
      repo.only_allow_merge_if_all_discussions_are_resolved===true,'unprotected')
    check(!await queued(item) && mr.merge_when_pipeline_succeeds===false,'already-queued')
    const identity = {base,queue}
    if (mr.has_conflicts===true) return {...identity,problem:'conflict'}
    const ci = mr.head_pipeline
    check(mr.diff_refs?.head_sha===head && ci?.project_id===repo.id && sha(ci.sha),'stale')
    // Merged-results pipelines use an internal commit, not the MR head.
    if (ci.sha!==head) {
      const commit = await api('/repository/commits/'+ci.sha)
      check(queue && ci.source==='merge_request_event' && commit.id===ci.sha &&
        commit.parent_ids?.length===2 && commit.parent_ids[0]===base && commit.parent_ids[1]===head,'stale')
    }
    if (ci.status==='failed' && positive(ci.id)) {
      const jobs = await page('/pipelines/'+ci.id+'/jobs?scope%5B%5D=failed')
      const transient = ['runner_system_failure','runner_interrupted','scheduler_failure','api_failure']
      if (jobs.length && jobs.every(job=>positive(job.id) && job.pipeline?.id===ci.id &&
          job.pipeline.sha===ci.sha && job.status==='failed')) {
        if (jobs.every(job=>transient.includes(job.failure_reason)))
          return {...identity,problem:'infrastructure',job:jobs[0].id}
        if (jobs.some(job=>job.failure_reason==='script_failure')) return {...identity,problem:'ci-failed'}
      }
    }
    if (ci.status!=='success') return {...identity,problem:ci.status==='failed'?'ci-unknown':'ci-pending'}
    if (mr.diff_refs.base_sha!==base) return {...identity,problem:'stale'}
    check(mr.blocking_discussions_resolved===true && mr.detailed_merge_status!=='requested_changes',
      'blocking-feedback')
    const approvals = await api(path+'/approvals')
    check(approvals.iid===number && approvals.project_id===repo.id && approvals.state==='opened' &&
      Array.isArray(approvals.approved_by) &&
      Number.isSafeInteger(approvals.approvals_required) && approvals.approvals_required>=0,'native-approval')
    if (approvals.approved!==true || approvals.approvals_left!==0)
      return {...identity,problem:'native-approval'}
    const users = new Set()
    if (approvals.approved_by.length && (await api('/approvals')).reset_approvals_on_push===true) {
      const viewer = await api('user')
      check(positive(viewer.id) && positive(mr.author?.id))
      const [version] = await page(path+'/versions')
      check(version?.head_commit_sha===head && Number.isFinite(Date.parse(version.created_at)),'stale')
      for (const {user,approved_at} of approvals.approved_by) {
        if (!positive(user?.id) || user.id===viewer.id || user.id===mr.author.id ||
            !(Date.parse(approved_at)>=Date.parse(version.created_at))) continue
        const profile = await api('users/'+user.id)
        if (profile.id!==user.id || profile.state!=='active' || profile.bot!==false) continue
        // Optional GitLab approvals can come from non-members. Require a
        // configured operator or effective Developer (or higher) membership.
        if (!allowed(profile.username)) {
          const member = await api('/members/all/'+user.id)
          if (member.id!==user.id || member.state!=='active' || !(member.access_level>=30)) continue
        }
        users.add(user.id)
      }
    }
    check(users.size>=approvals.approvals_required,'native-approval')
    check(mr.has_conflicts===false && mr.detailed_merge_status==='mergeable','mergeability')
    const changes = await page(path+'/diffs')
    check(changes.length && String(changes.length)===mr.changes_count)
    return {...identity,...diffStats(changes),approved:users.size>0,policy:approvals.approvals_required}
  }
  async function repairSource({sourceBranch,base,head}) {
    const repo = await project()
    check(repo.default_branch && repo.default_branch!==sourceBranch,'repair-source')
    const source = await api('/repository/branches/'+encodeURIComponent(sourceBranch))
    const branch = await api('/repository/branches/'+target)
    check(branch.name===baseBranch && branch.protected===true && branch.commit?.id===base,'stale')
    check(source.name===sourceBranch && source.protected===false && source.commit?.id===head,'repair-source')
  }
  async function submit({number,queue,head}) {
    if (queue) {
      const {id} = await api('/merge_trains/merge_requests/'+number,'POST',{sha:head})
      check(positive(id))
      return id
    }
    await api('/merge_requests/'+number+'/merge','PUT',{sha:head})
  }
  function unchanged({mr:a,repo},{mr:b,repo:next}) {
    return a.updated_at===b.updated_at && a.detailed_merge_status===b.detailed_merge_status &&
      a.head_pipeline?.id===b.head_pipeline?.id && a.head_pipeline?.status===b.head_pipeline?.status &&
      repo.merge_trains_enabled===next.merge_trains_enabled && repo.merge_method===next.merge_method
  }
  const cancel = ({number})=>api('/merge_requests/'+number+'/cancel_auto_merge','POST')
  async function retry(job) {
    const result = await api('/jobs/'+job+'/retry','POST')
    return positive(result.id) && result.id!==job
  }
  async function baseTip() {
    const branch = await api('/repository/branches/'+target)
    check(branch.name===baseBranch && branch.protected===true && sha(branch.commit?.id),'stale')
    return branch.commit.id
  }
  return {list,read,events,operator,inspect,submit,queued,unchanged,cancel,retry,repairSource,baseTip}
}
