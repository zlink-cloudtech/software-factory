import { withoutApprovalKeys } from './approval.mjs'
// Explicit operator command only. Git may create one new branch, never update
// an existing ref. GitHub (not this driver) is responsible for merging the PR.
import {execFileSync} from 'node:child_process'

function run(command, args, cwd) {
  try {
    return execFileSync(command, args, {
      cwd, encoding:'utf8', timeout:90000, stdio:['ignore','pipe','pipe'],
      env:{...withoutApprovalKeys(process.env), GH_PROMPT_DISABLED:'1', GIT_TERMINAL_PROMPT:'0'}
    })
  } catch (error) {
    // Avoid echoing remote configuration or credential helper output.
    if (error.code === 'ENOENT') throw Error('请先安装 ' + command)
    throw Error(command + ' ' + args[0] + ' 失败，请检查 origin、GitHub 权限与网络后重试')
  }
}

function repository(url) {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?\n?$/i.exec(url)
  if (!match || ['.','..'].includes(match[2])) throw Error('origin 必须是单一 github.com HTTPS 或 SSH 仓库')
  return match[1] + '/' + match[2]
}

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
const positive = n => Number.isSafeInteger(n) && n > 0

export function githubTarget({item,baseBranch,cwd}, exec = run) {
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) throw Error('工厂工作进程无权交付 PR')
  const {id,head,prBase,pr} = item
  if (!sha(head) || !sha(prBase) || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(id))
    throw Error('工单或候选提交无效')
  const branch = 'factory/' + id + '-' + head.slice(0,12)
  if (!baseBranch || branch === baseBranch) throw Error('禁止写入基线')
  const git = (...args) => exec('git',args,cwd)
  const slug = repository(git('remote','get-url','--all','origin'))
  const push = repository(git('remote','get-url','--push','--all','origin'))
  const same = name => typeof name === 'string' && name.toLowerCase() === slug.toLowerCase()
  if (!same(push)) throw Error('origin 的 fetch 和 push 仓库不一致')
  const api = (method,path,...fields) => JSON.parse(exec('gh',[
    'api','--hostname','github.com','--method',method,'repos/' + slug + path,...fields
  ],cwd))
  function verify(data) {
    if (!same(data?.head?.repo?.full_name) || !same(data?.base?.repo?.full_name) ||
        data.head.ref !== branch || data.head.sha !== head || data.base.ref !== baseBranch ||
        !positive(data.number) || data.html_url !== 'https://github.com/' + data.base.repo.full_name + '/pull/' + data.number)
      throw Error('PR 来源、目标、提交或链接不匹配')
  }
  function readPR() {
    if (!positive(pr?.number)) throw Error('无有效 PR 编号')
    const data = api('GET','/pulls/' + pr.number)
    verify(data)
    if (data.number !== pr.number || data.html_url !== pr.url) throw Error('PR 身份变更')
    return data
  }
  return {api,git,slug,same,branch,readPR,verify}
}

export function githubPR({action,item,baseBranch,cwd}, exec = run) {
  if (!['open','sync'].includes(action)) throw Error('工单或候选提交无效')
  const {id,head,prBase} = item
  const {api,git,slug,same,branch,readPR,verify} = githubTarget({item,baseBranch,cwd},exec)
  if (action === 'sync') {
    const data = readPR()
    if (data.state !== 'closed') throw Error('PR 尚未关闭或合并')
    if (data.merged === false) return {closed:true}
    if (data.merged !== true || !sha(data.merge_commit_sha)) throw Error('缺少合并提交证据')
    return {mergeCommit:data.merge_commit_sha}
  }

  const repo = api('GET','')
  if (!same(repo.full_name) || !repo.default_branch || repo.default_branch === branch)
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
  const matches = api('GET','/pulls','-f','state=open','-f','base=' + baseBranch,
    '-f','head=' + slug.split('/')[0] + ':' + branch)
  if (!Array.isArray(matches) || matches.length > 1) throw Error('无法唯一确定 PR')
  const data = matches.length ? matches[0] : api('POST','/pulls',
    '-f','head=' + branch,'-f','base=' + baseBranch,'-f','title=Factory ' + id,
    '-f','body=Candidate commit ' + head)
  verify(data)
  if (data.state !== 'open' || data.base.sha !== prBase) throw Error('PR 已关闭或基线发生变化，请核对远端')
  return {number:data.number,url:data.html_url}
}
