import {withoutApprovalKeys} from '../approval.mjs'
// GitLab counterpart of src/pull-request.mjs. Explicit operator command only.
// Git may create one new branch, never update an existing ref. GitLab (not
// this driver) is responsible for merging the merge request.
import {execFileSync} from 'node:child_process'

const host = 'gitlab.com'

function environment() {
  // Pin glab to gitlab.com; drop host overrides that could redirect the API.
  const env = withoutApprovalKeys(process.env)
  for (const name of ['GITLAB_URI','GL_HOST','GITLAB_API_HOST']) delete env[name]
  return {...env, GITLAB_HOST:host, NO_PROMPT:'1', GIT_TERMINAL_PROMPT:'0'}
}

function run(command, args, cwd) {
  try {
    return execFileSync(command, args, {
      cwd, encoding:'utf8', timeout:90000, stdio:['ignore','pipe','pipe'],
      env:environment()
    })
  } catch (error) {
    // Avoid echoing remote configuration or credential helper output.
    if (error.code === 'ENOENT') throw Error('请先安装 ' + command)
    throw Error(command + ' ' + args[0] + ' 失败，请检查 origin、GitLab 权限与网络后重试')
  }
}

// gitlab.com namespace/project segments, at least group/project, subgroups
// allowed. Reserved and traversal segments are rejected.
const segment = /^[a-z0-9_](?:[a-z0-9_.-]{0,253}[a-z0-9_-])?$/i
function project(url) {
  const match = /^(?:https:\/\/gitlab\.com\/|ssh:\/\/git@gitlab\.com\/|git@gitlab\.com:)([^\s@:?#]+?)(?:\.git)?\/?\n?$/i.exec(url)
  const parts = match?.[1].split('/') ?? []
  if (parts.length < 2 || parts.length > 21 || !parts.every(p => segment.test(p) && !/\.(?:git|atom)$/i.test(p)))
    throw Error('origin 必须是单一 gitlab.com HTTPS 或 SSH 项目')
  return parts.join('/')
}

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
const positive = n => Number.isSafeInteger(n) && n > 0

export function gitlabTarget({item,baseBranch,cwd}, exec = run) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) throw Error('工厂工作进程无权交付 MR')
  const {id,head,prBase,pr} = item
  if (!sha(head) || !sha(prBase) || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(id))
    throw Error('工单或候选提交无效')
  const branch = 'factory/' + id + '-' + head.slice(0,12)
  if (!baseBranch || branch === baseBranch) throw Error('禁止写入基线')
  const git = (...args) => exec('git',args,cwd)
  const slug = project(git('remote','get-url','--all','origin'))
  const push = project(git('remote','get-url','--push','--all','origin'))
  const same = name => typeof name === 'string' && name.toLowerCase() === slug.toLowerCase()
  if (!same(push)) throw Error('origin 的 fetch 和 push 项目不一致')
  const base = 'projects/' + encodeURIComponent(slug)
  const api = (method,path,query,...fields) => JSON.parse(exec('glab',[
    'api','--hostname',host,'--method',method,
    base + path + (query ? '?' + new URLSearchParams(query) : ''),...fields
  ],cwd))
  function readProject() {
    const repo = api('GET','')
    if (!same(repo?.path_with_namespace) || !positive(repo.id) ||
        repo.web_url !== 'https://' + host + '/' + repo.path_with_namespace)
      throw Error('origin 项目身份异常')
    return repo
  }
  function verify(data,repo) {
    if (data?.project_id !== repo.id || data.source_project_id !== repo.id || data.target_project_id !== repo.id ||
        data.source_branch !== branch || data.sha !== head || data.target_branch !== baseBranch ||
        (data.diff_refs != null && data.diff_refs.head_sha !== head) ||
        !positive(data.iid) || data.web_url !== repo.web_url + '/-/merge_requests/' + data.iid)
      throw Error('MR 来源、目标、提交或链接不匹配')
  }
  function readMR(repo) {
    if (!positive(pr?.number)) throw Error('无有效 MR 编号')
    const data = api('GET','/merge_requests/' + pr.number)
    verify(data,repo)
    if (data.iid !== pr.number || data.web_url !== pr.url) throw Error('MR 身份变更')
    return data
  }
  return {api,git,slug,branch,readProject,readMR,verify}
}

export function gitlabPR({action,item,baseBranch,cwd}, exec = run) {
  if (!['open','sync'].includes(action)) throw Error('工单或候选提交无效')
  const {id,head,prBase} = item
  const {api,git,branch,readProject,readMR,verify} = gitlabTarget({item,baseBranch,cwd},exec)
  const repo = readProject()
  if (action === 'sync') {
    const data = readMR(repo)
    if (data.state === 'closed') return {closed:true}
    if (data.state !== 'merged') throw Error('MR 尚未关闭或合并')
    // Merge commit, or the squash commit of a fast-forward squash merge.
    const commit = data.merge_commit_sha ?? data.squash_commit_sha
    if (!sha(commit)) throw Error('缺少合并提交证据')
    return {mergeCommit:commit}
  }

  if (!repo.default_branch || repo.default_branch === branch)
    throw Error('origin 身份异常或交付分支是默认分支')
  const ref = 'refs/heads/' + branch
  const remote = name => git('ls-remote','--refs','origin',name).trim()
  const verifyBase = () => {
    const base = 'refs/heads/' + baseBranch
    if (remote(base) !== prBase + '\t' + base) throw Error('远端基线已变更，请先同步本地基线再重试')
  }
  verifyBase()
  const existing = remote(ref)
  if (existing && existing !== head + '\t' + ref) throw Error('远端分支已有其他提交，拒绝覆盖')
  if (!existing) {
    // Empty expected value is a create-only compare-and-swap, including races
    // where an unrelated branch appears after ls-remote.
    git('-c','remote.origin.mirror=false','push','--no-follow-tags','--recurse-submodules=no',
      '--force-with-lease=' + ref + ':','origin',head + ':' + ref)
    verifyBase()
  }
  const matches = api('GET','/merge_requests',{state:'opened',source_branch:branch,target_branch:baseBranch})
  if (!Array.isArray(matches) || matches.length > 1) throw Error('无法唯一确定 MR')
  const data = matches.length ? matches[0] : api('POST','/merge_requests',null,
    '-f','source_branch=' + branch,'-f','target_branch=' + baseBranch,'-f','title=Factory ' + id,
    '-f','description=Candidate commit ' + head)
  verify(data,repo)
  // diff_refs may still be computing on a fresh MR; recheck the remote base.
  if (data.state !== 'opened' || (data.diff_refs != null && data.diff_refs.start_sha !== prBase))
    throw Error('MR 已关闭或基线发生变化，请核对远端')
  verifyBase()
  return {number:data.iid,url:data.web_url}
}
