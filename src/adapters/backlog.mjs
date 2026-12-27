import {execFile} from 'node:child_process'
import {withoutApprovalKeys} from '../approval.mjs'

const positive = n => Number.isSafeInteger(n) && n > 0
const invalid = () => { throw Error('Issue 来源、分页或平台返回无效，请核对仓库和权限') }
const time = value => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) invalid()
  return Date.parse(value)
}
function run(name,args,cwd,{input,signal}) {
  return new Promise((resolve,reject) => {
    const child = execFile(name,args,{
      cwd,signal,timeout:60000,maxBuffer:32*1024*1024,encoding:'utf8',
      env:{...withoutApprovalKeys(process.env),GH_PROMPT_DISABLED:'1',GLAB_PROMPT_DISABLED:'1',GIT_TERMINAL_PROMPT:'0'}
    },(error,stdout) => error ? reject(error) : resolve(stdout))
    child.stdin.on('error',reject)
    child.stdin.end(input)
  })
}

export function backlogClient(root,{provider,repository},{exec = run,signal}) {
  const github = provider === 'gh'
  const host = github ? 'github.com' : 'gitlab.com'
  const project = github ? 'repos/'+repository : 'projects/'+encodeURIComponent(repository)
  const endpoint = project+'/issues'
  const base = 'https://'+host+'/'+repository+(github ? '/issues/' : '/-/issues/')
  const path = number => positive(number) ? endpoint+'/'+number : invalid()
  async function api(url,method = 'GET',data) {
    try {
      signal?.throwIfAborted()
      const args = ['api','--hostname',host,'--method',method,url,...(data ? ['--input','-'] : [])]
      const result = await exec(provider,args,root,{input:JSON.stringify(data),signal})
      signal?.throwIfAborted()
      return JSON.parse(result)
    } catch {
      throw Error(signal?.aborted ? 'Issue 同步已取消' : 'Issue '+provider+' 请求失败，请核对登录、权限、网络及远端结果')
    }
  }
  async function pages(url) {
    const all = [], seen = new Set()
    for (let page = 1; ; page++) {
      const rows = await api(url+(url.includes('?') ? '&' : '?')+'per_page=100&page='+page)
      if (!Array.isArray(rows) || rows.length > 100) invalid()
      for (const row of rows) {
        if (!positive(row?.id) || seen.has(row.id)) invalid()
        seen.add(row.id)
        all.push(row)
      }
      if (rows.length < 100) return all
    }
  }
  function normalize(row,expected) {
    const number = github ? row?.number : row?.iid
    const url = github ? row?.html_url : row?.web_url
    const body = github ? row?.body : row?.description
    if (!positive(number) || !positive(row.id) || (expected && number !== expected) ||
        typeof url !== 'string' || url.toLowerCase() !== (base+number).toLowerCase() || row.pull_request ||
        typeof row.title !== 'string' || (body !== null && typeof body !== 'string') ||
        !Array.isArray(row.labels) || !['closed',github ? 'open' : 'opened'].includes(row.state)) invalid()
    const labels = row.labels.map(label => github ? label?.name : label)
    if (labels.some(label => typeof label !== 'string' || !label)) invalid()
    return {number,url,title:row.title,body:body ?? '',labels,closed:row.state === 'closed'}
  }
  async function list() {
    const sort = github ? 'sort=created&direction=asc' : 'scope=all&order_by=created_at&sort=asc'
    const rows = await pages(endpoint+'?state=all&labels=factory%3Aready&'+sort)
    return rows.filter(row => github ? !row.pull_request : !row.issue_type || row.issue_type === 'issue')
      .map(row => normalize(row))
  }
  async function get(number) {
    const row = await api(path(number))
    if (!github && row?.issue_type && row.issue_type !== 'issue') invalid()
    return normalize(row,number)
  }

  // updated_at also changes on ordinary comments and status labels. Ask for
  // the content edit clock, comparing the actual text across both snapshots.
  async function edits({number,title,body}) {
    const [owner,name] = repository.split('/')
    const query = github
      ? `{ repository(owner:"${owner}",name:"${name}") { issue(number:${number}) { title body lastEditedAt duplicateOf { number } } } }`
      : `{ namespace(fullPath:"${repository}") { workItem(iid:"${number}") { title duplicatedToWorkItemUrl widgets { ... on WorkItemWidgetDescription { description lastEditedAt edited } } } } }`
    const result = await api('graphql','POST',{query})
    if (result?.errors || !result?.data) invalid()
    const record = github ? result.data.repository?.issue : result.data.namespace?.workItem
    const content = github ? record : record?.widgets?.find?.(w => w && 'description' in w)
    if (!content || content.lastEditedAt === undefined || (content.edited && !content.lastEditedAt)) invalid()
    const text = github ? content.body : content.description
    return {changed:title !== record.title || body !== (text ?? ''),
      duplicate:!!(record.duplicateOf || record.duplicatedToWorkItemUrl),
      edited:content.lastEditedAt === null ? 0 : time(content.lastEditedAt)}
  }
  async function events(number,merge = false) {
    const url = merge && !github ? project+'/merge_requests/'+number : path(number)
    const rows = await pages(url+(github ? '/events' : '/resource_label_events'))
    return rows.map(row => {
      const action = github ? row.event : row.action
      const add = action === (github ? 'labeled' : 'add')
      const remove = action === (github ? 'unlabeled' : 'remove')
      if ((!github && !add && !remove) || ((add || remove) && typeof row.label?.name !== 'string')) invalid()
      const login = github ? row.actor?.type === 'User' && row.actor.login
        : row.user?.state === 'active' && !row.user.bot && row.user.username
      return {id:row.id,at:time(row.created_at),login,add,label:add || remove ? row.label.name : undefined,
        changed:['renamed','reopened','transferred','marked_as_duplicate'].includes(action)}
    }).sort((a,b) => b.at-a.at || b.id-a.id)
  }
  async function update(number,add,remove) {
    const url = path(number)
    if (!add && !remove.length) return
    if (github) {
      if (add) await api(url+'/labels','POST',{labels:[add]})
      for (const label of remove) await api(url+'/labels/'+encodeURIComponent(label),'DELETE')
    } else {
      await api(url,'PUT',{add_labels:add,remove_labels:remove.length ? remove.join(',') : undefined})
    }
  }
  async function close(number) {
    const result = github ? await api(path(number),'PATCH',{state:'closed'})
      : await api(path(number),'PUT',{state_event:'close'})
    const closed = normalize(result,number)
    if (!closed.closed) invalid()
    return closed
  }

  async function mergeLabel({number,head,branch},baseBranch,allowed) {
    const viewer = await api('user')
    const login = github ? viewer?.login : viewer?.username
    if (typeof login !== 'string' || !allowed.has(login.toLowerCase()) || !positive(viewer.id) ||
        (github ? viewer.type !== 'User' : viewer.state !== 'active' || viewer.bot !== false))
      throw Error('当前平台用户无权标记合并')
    const label = 'factory:merge'
    const history = (await events(number,true)).filter(e => e.label?.toLowerCase() === label)
    const url = project+(github ? '/pulls/' : '/merge_requests/')+number
    const repo = !github && await api(project)
    const pr = await api(url)
    const valid = github
      ? pr?.number === number && pr.state === 'open' && pr.user?.id === viewer.id &&
        pr.head?.repo?.full_name === repository && pr.base?.repo?.full_name === repository &&
        pr.head.ref === branch && pr.head.sha === head && pr.base.ref === baseBranch
      : repo?.path_with_namespace === repository && positive(repo.id) && pr?.iid === number &&
        pr.state === 'opened' && pr.author?.id === viewer.id &&
        pr.source_project_id === repo.id && pr.target_project_id === repo.id &&
        pr.source_branch === branch && pr.sha === head && pr.target_branch === baseBranch
    if (!valid || pr.draft !== false || !Array.isArray(pr.labels)) throw Error('工厂 PR/MR 身份或版本无法确认')
    const labels = pr.labels.map(l => github ? l?.name : l)
    if (labels.some(l => typeof l !== 'string')) invalid()
    if (history.length || labels.some(l => l.toLowerCase() === label)) {
      const last = history[0]
      if (labels.includes(label) && last?.add && typeof last.login === 'string' &&
          allowed.has(last.login.toLowerCase())) return
      throw Error('合并标签已撤销或授权不明')
    }
    if (github) await api(path(number)+'/labels','POST',{labels:[label]})
    else await api(url,'PUT',{add_labels:label})
  }
  return {list,get,edits,events,update,close,mergeLabel}
}
