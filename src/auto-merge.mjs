import {githubTarget} from './pull-request.mjs'

const positive = value => Number.isSafeInteger(value) && value > 0

// Require effective branch rules, including a named source app for each
// required check. Never infer protection from a green overall PR badge.
function requirements(api,baseBranch) {
  const rules = api('GET','/rules/branches/' + encodeURIComponent(baseBranch) + '?per_page=100')
  if (!Array.isArray(rules) || rules.length >= 100) return
  const pulls = rules.filter(rule => rule.type === 'pull_request')
  const checks = rules.filter(rule => rule.type === 'required_status_checks')
  if (!pulls.length || !checks.length || pulls.some(({parameters:p}) =>
    p?.required_approving_review_count !== 0 || p.require_code_owner_review ||
    p.require_last_push_approval || p.required_reviewers?.length)) return
  const required = []
  for (const {parameters:p} of checks) {
    if (p?.strict_required_status_checks_policy !== true ||
        !Array.isArray(p.required_status_checks) || !p.required_status_checks.length) return
    for (const check of p.required_status_checks) {
      if (typeof check.context !== 'string' || !check.context.trim() || !positive(check.integration_id)) return
      required.push(check)
    }
  }
  // Omitted bypass_actors means we cannot establish that the current
  // credential has no exception. Leave this PR for normal GitHub review.
  for (const id of new Set([...pulls,...checks].map(rule => rule.ruleset_id))) {
    if (!positive(id)) return
    const policy = api('GET','/rulesets/' + id)
    if (policy.id !== id || policy.enforcement !== 'active' || policy.target !== 'branch' ||
        !Array.isArray(policy.bypass_actors) || policy.bypass_actors.length) return
  }
  return required
}

function successful(api,head,checks) {
  const {total_count,check_runs} = api('GET','/commits/' + head + '/check-runs?filter=latest&per_page=100')
  if (!Array.isArray(check_runs) || check_runs.length !== total_count) return false
  return checks.every(({context,integration_id}) => {
    const matches = check_runs.filter(run => run.name === context && run.app?.id === integration_id)
    return matches.length === 1 && matches[0].head_sha === head &&
      matches[0].status === 'completed' && matches[0].conclusion === 'success'
  })
}

// Called only after the engine verifies project opt-in and signed-off local
// evidence. A successful API response does not replace the sync receipt.
export function tryAutoMerge({cwd,item,baseBranch},exec) {
  const blocked = {status:'blocked'}, waiting = {status:'waiting'}
  try {
    const {head,merge,prBase,pr} = item
    if (item.state !== 'pr-open' || item.needsHuman || merge?.decision ||
        !['auto','risk-based'].includes(merge?.mode) ||
        !Array.isArray(merge.reasons) || merge.reasons.length) return blocked
    const {api,readPR} = githubTarget({cwd,item,baseBranch},exec)
    function ready() {
      const data = readPR()
      if (data.base.sha !== prBase || data.state !== 'open' || data.draft !== false ||
          data.merged !== false) return blocked
      if (data.mergeable !== true || data.mergeable_state !== 'clean') return waiting
    }
    const initial = ready()
    if (initial) return initial
    const checks = requirements(api,baseBranch)
    if (!checks) return blocked
    if (!successful(api,head,checks)) return waiting
    // GitHub's merge endpoint pins the head only. Recheck the base and
    // readiness immediately before submitting through the protected API.
    const changed = ready()
    if (changed) return changed
    const result = api('PUT','/pulls/' + pr.number + '/merge','-f','sha=' + head)
    if (result.merged === true && typeof result.sha === 'string' && /^[0-9a-f]{40}$/.test(result.sha))
      return {status:'merged'}
    return waiting
  } catch {
    // An unavailable API or ambiguous write must never mutate local status.
    return {status:'unavailable'}
  }
}
