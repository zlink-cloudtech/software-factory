import {storage} from './storage.mjs'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import * as fs from 'node:fs'
import {join} from 'node:path'
import {withoutApprovalKeys} from './approval.mjs'

const plain = value => value !== null && typeof value === 'object' &&
  [null,Object.prototype].includes(Object.getPrototypeOf(value))
const positive = n => Number.isSafeInteger(n) && n > 0
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)

export function issuePolicy(config = {}) {
  if (!plain(config)) throw Error('配置必须是对象')
  if (!Object.hasOwn(config,'issues')) return {provider:'gh'}
  const policy = config.issues
  if (!plain(policy) || !Object.hasOwn(policy,'provider') || Object.keys(policy).length !== 1 ||
      !['gh','glab','none'].includes(policy.provider)) throw Error('issues.provider 必须为 gh、glab 或 none')
  return {provider:policy.provider}
}

function run(name,args,cwd,{input,signal}) {
  return new Promise((resolve,reject) => {
    const child = execFile(name,args,{
      cwd,signal,timeout:90000,maxBuffer:16*1024*1024,encoding:'utf8',
      env:{...withoutApprovalKeys(process.env),GH_PROMPT_DISABLED:'1',GIT_TERMINAL_PROMPT:'0',GLAB_PROMPT_DISABLED:'1'}
    },(error,stdout) => error ? reject(error) : resolve(stdout))
    child.stdin.on('error',reject)
    child.stdin.end(input)
  })
}

// Only errors created here may cross the adapter boundary. CLI output, JSON
// parse errors, paths and abort reasons can all contain private information.
class IssueError extends Error {}

function repository(url,host) {
  const prefix = ['https://'+host+'/', 'ssh://git@'+host+'/', 'git@'+host+':']
    .find(p => url.toLowerCase().startsWith(p))
  const slug = prefix && url.slice(prefix.length).replace(/\n$/,'').replace(/\/$/,'').replace(/\.git$/,'')
  const parts = slug?.split('/')
  if (!parts || parts.length < 2 || (host === 'github.com' && parts.length !== 2) ||
      parts.some(part => ['.','..'].includes(part) || !/^[a-z0-9_.][a-z0-9_.-]*$/i.test(part)))
    throw new IssueError('Issue 需要单一的 '+host+' HTTPS 或 SSH origin')
  return slug
}

// Keep published fields on one line, outside Markdown/quick actions.
// Refuse suspicious values instead of sending a silently rewritten spec:
// each violation is reported with its field path and never edited in place.
function publicText(value, path = 'text') {
  if (typeof value !== 'string' || !value.trim()) throw new IssueError('Issue 规格字段无效（' + path + '）')
  const text = value.replace(/\s+/gu,' ').trim()
  // Only closed-vocabulary examples can stand for a temporary path. Never
  // match a real component, nested path, or a user-supplied placeholder name.
  const normalized = text.normalize('NFKC')
    .replace(/(^|[\s`])\/tmp\/<(?:(?:不存在的|临时|示例)?(?:目录|文件)|(?:missing-|example-)?(?:dir|file))>(?=$|[\s`，。；])/gu,'$1<temporary example>')
    // An inline scoped package begins immediately after its opening tick.
    // Keep the entire package name visible to all credential checks below.
    .replace(/`(?=@[a-z0-9-]+\/[a-z0-9._-]+(?:`|\s|$))/gi,' ')
  const rules = [
    ['控制字符', /[\p{Cc}\p{Cf}]/u],
    ['联系方式或网址', /:\/\/|www\.|[^\s@]@[\p{L}\p{N}.-]/iu],
    ['本机路径', /[a-z]:[\\/]|\\\\|~\/|\/(?:home|root|tmp|private|var|mnt|Volumes|etc|opt)\/|(?<!\/(?:v\d+|api))\/users\//i],
    ['绝对路径', /(?:^|\s)(?:\.\.|\/(?!(?:v\d+|api)\/)[\w.-]+)\//i],
    ['疑似凭据', /(?:token|authorization|password|passwd|api[-_ ]?key|secret|密钥|密码|令牌|口令)\s*["']?\s*[:=]|bearer\s+\S|-----BEGIN /i],
    ['疑似凭据', /(?:gh[pousr]_|github_pat_|glpat-|(?<![a-z0-9])sk[-_]|AKIA|xox[baprs]-)[\w-]{6,}|eyJ[\w-]+\.[\w-]+\./i]
  ]
  const hit = rules.find(([, rule]) => rule.test(normalized))
  if (hit) throw new IssueError('Issue 含疑似凭证、邮箱、链接或私人路径：字段 ' + path + ' 命中' + hit[0] + '，请清理并脱敏后重试')
  return text
}

// Exposed so other published artefacts (for example Technical Plan task
// titles shown in factory state and PRs) obey the same limits and never get
// silently rewritten.
export function assertPublicText(value, path) {
  return publicText(value, path)
}

function optionalText(value, path) {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim())
    ? undefined : publicText(value, path)
}

const LABELS = {
  reproduce: '复现条件', actual: '实际表现', expected: '预期表现', invariants: '不变量', regression: '回归范围',
  audience: '读者', information: '信息需求', question: '研究问题', hypothesis: '假设', budget: '投入预算', stop: '停止条件'
}

// Every section is rendered only when it has content, so a simple need never
// carries template filler. Each piece of text is published exactly once.
export function renderPublication({id,type,spec,digest}) {
  if (typeof id !== 'string' || !/^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i.test(id) ||
      !hex(digest) || typeof type !== 'string' || !['feat','bug','refactor','doc','research'].includes(type) ||
      !spec || typeof spec !== 'object' || Array.isArray(spec)) throw new IssueError('Issue 工单或规格摘要无效')
  const prefix = '[Factory ' + publicText(id, 'id') + ']'
  const marker = '<!-- factory-ticket:' + id + ' '
  const version = typeof spec.version === 'string' && spec.version.trim() ? publicText(spec.version, 'version') : String(SPEC_VERSION)
  const goal = publicText(spec.goal, 'goal')
  const title = prefix + ' ' + Array.from(goal).slice(0, 120).join('')
  const lines = []
  const section = (heading, render) => {
    const out = []
    render(out)
    if (out.length) lines.push('## ' + heading, ...out)
  }
  const acLine = (row, path) => '- `' + publicText(row.id, path + '.id') + '` · '
    + publicText(row.expected, path + '.expected') + ' · 验证方式 ' + publicText(row.verify, path + '.verify')
  section('目标 · ' + type, out => out.push('- `' + goal + '`', '- 规格版本：' + version))
  section('范围', out => out.push('- `' + publicText(spec.scope, 'scope') + '`'))
  if (type === 'feat') {
    if (Array.isArray(spec.stories) && spec.stories.length) section('用户故事', out => {
      for (const [i, row] of spec.stories.entries()) {
        const at = 'stories[' + i + ']'
        out.push('- `' + publicText(row.id, at + '.id') + '` 作为 ' + publicText(row.as, at + '.as')
          + '，我想 ' + publicText(row.want, at + '.want') + '，以便 ' + publicText(row.so, at + '.so'))
      }
    })
    if (Array.isArray(spec.scenarios) && spec.scenarios.length) section('场景', out => {
      for (const [i, row] of spec.scenarios.entries()) {
        const at = 'scenarios[' + i + ']'
        const refs = Array.isArray(row.features)
          ? row.features.map((id, k) => publicText(id, at + '.features[' + k + ']')) : []
        out.push('### ' + publicText(row.id, at + '.id') + ' · ' + publicText(row.title, at + '.title')
          + ' · ' + publicText(row.priority, at + '.priority')
          + (row.story ? ' · 故事 ' + publicText(row.story, at + '.story') : ''))
        if (refs.length) out.push('- 功能：' + refs.map(id => '`' + id + '`').join('、'))
        if (row.given !== undefined) out.push('- 前提：' + publicText(row.given, at + '.given'))
        if (row.when !== undefined) out.push('- 操作：' + publicText(row.when, at + '.when'))
        if (row.then !== undefined) out.push('- 结果：' + publicText(row.then, at + '.then'))
        if (row.scenario !== undefined) out.push('- 场景：' + publicText(row.scenario, at + '.scenario'))
        if (row.rationale !== undefined) out.push('- 优先级理由：' + publicText(row.rationale, at + '.rationale'))
        if (row.test !== undefined) out.push('- 验证方法：' + publicText(row.test, at + '.test'))
        const acceptance = Array.isArray(row.acceptance) ? row.acceptance : []
        for (const [k, ac] of acceptance.entries()) out.push(acLine(ac, at + '.acceptance[' + k + ']'))
      }
    })
    if (Array.isArray(spec.features) && spec.features.length) section('功能', out => {
      for (const [i, row] of spec.features.entries()) {
        const at = 'features[' + i + ']'
        out.push('- `' + publicText(row.id, at + '.id') + '` ' + publicText(row.title, at + '.title')
          + ' · ' + publicText(row.description, at + '.description'))
      }
    })
    if (Array.isArray(spec.journey) && spec.journey.length) section('整体旅程验收', out => {
      for (const [i, row] of spec.journey.entries()) out.push(acLine(row, 'journey[' + i + ']'))
    })
    const rules = optionalText(spec.rules, 'rules')
    if (rules) section('跨场景规则', out => out.push('- `' + rules + '`'))
    const constraints = optionalText(spec.constraints, 'constraints')
    if (constraints) section('非功能约束', out => out.push('- `' + constraints + '`'))
    if (spec.ui && typeof spec.ui === 'object') {
      const entries = Object.entries(spec.ui).filter(([key, value]) => key !== 'applicable' && typeof value === 'string' && value.trim())
      if (entries.length) section('界面与体验', out => {
        for (const [key, value] of entries) out.push('- ' + key + '：' + publicText(value, 'ui.' + key))
      })
    }
  } else {
    for (const name of Object.keys(LABELS)) {
      const value = optionalText(spec[name], name)
      if (value) section(LABELS[name], out => out.push('- `' + value + '`'))
    }
    if (Array.isArray(spec.acceptance) && spec.acceptance.length) {
      section(type === 'refactor' ? '回归验收' : '验收条件', out => {
        for (const [i, row] of spec.acceptance.entries()) out.push(acLine(row, 'acceptance[' + i + ']'))
      })
    }
  }
  lines.push('## 非目标', '- `' + publicText(spec.nonGoals, 'nonGoals') + '`')
  const body = [marker + 'sha256:' + digest + ' -->', ...lines].join('\n')
  if (Buffer.byteLength(body) > 60000) throw new IssueError('Issue 规格过长')
  return {prefix, marker, title, body}
}

// Compatibility name used by the durable receipt protocol.
function publication(request) {
  return renderPublication(request)
}


function receiptFile(root,id) {
  let dir
  try {
    dir = join(storage(root,{create:true}).dir,'issues')
    fs.mkdirSync(dir,{recursive:true,mode:0o700})
    if (!fs.lstatSync(dir).isDirectory()) throw Error()
  } catch { throw new IssueError('Issue 回执目录无效') }
  return join(dir,id+'.json')
}

// A complete, exclusive intent is also the cross-process create lock. Never
// retry an uncertain POST until the issue is visible or an operator reconciles it.
function publish(file,value,replace) {
  const tmp = file+'.'+randomUUID()
  fs.writeFileSync(tmp,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx',flush:true})
  try {
    if (replace) fs.renameSync(tmp,file)
    else fs.linkSync(tmp,file)
  } catch (error) {
    if (error.code === 'EEXIST') throw new IssueError('Issue 正在同步，请重试')
    throw error
  } finally { fs.rmSync(tmp,{force:true}) }
}

async function sync(root,provider,request,exec) {
  const {id,digest,previous,signal,beforeCreate} = request
  const {prefix,marker,title,body} = publication(request)
  const github = provider === 'gh'
  const host = github ? 'github.com' : 'gitlab.com'
  function check() {
    if (signal?.aborted) throw new IssueError('Issue 同步已取消')
  }
  async function command(name,args,input) {
    check()
    try {
      const output = await exec(name,args,root,{input,signal})
      return name === 'git' ? output : JSON.parse(output)
    } catch (error) {
      check()
      if (error?.code === 'ENOENT') throw new IssueError('请先安装 '+name)
      if (name === 'git') throw new IssueError('Issue 无法读取 origin，请确认当前项目是 Git 仓库且已配置 origin')
      throw new IssueError('Issue '+name+' 失败，请检查 origin、权限、网络及远端结果后重试')
    }
  }
  const remote = async (...flags) => repository(await command('git',['remote','get-url',...flags,'--all','origin']),host)
  const slug = await remote()
  const same = value => typeof value === 'string' && value.toLowerCase() === slug.toLowerCase()
  if (!same(await remote('--push'))) throw new IssueError('Issue origin 的 fetch 和 push 仓库不一致')
  const api = (path,data) => command(provider,[
    'api','--hostname',host,'--method',data ? 'POST' : 'GET',path,...(data ? ['--input','-'] : [])
  ],data && JSON.stringify(data))
  const project = github ? 'repos/'+slug : 'projects/'+encodeURIComponent(slug)
  const repo = await api(project)
  const canonical = github ? repo?.full_name : repo?.path_with_namespace
  if (!same(canonical) || (!github && !positive(repo.id))) throw new IssueError('Issue 仓库与 origin 不符')
  const endpoint = (github ? project : 'projects/'+repo.id)+'/issues'
  const base = 'https://'+host+'/'+canonical+(github ? '/issues/' : '/-/issues/')
  const file = receiptFile(root,id)
  const stat = fs.lstatSync(file,{throwIfNoEntry:false})
  if (stat && (!stat.isFile() || stat.size > 8192)) throw new IssueError('Issue 回执无效')
  const saved = stat && JSON.parse(fs.readFileSync(file,'utf8'))
  let known
  for (const record of [saved,previous]) {
    if (record === undefined || (record === previous && plain(record) && record.provider === 'none')) continue
    if (!plain(record) || record.provider !== provider || !hex(record.digest))
      throw new IssueError('Issue 回执来源无效')
    if (record.pending === true && record === saved && record.base === base && record.digest === digest) continue
    if (!positive(record.number) || record.url !== base+record.number || (known && known !== record.number))
      throw new IssueError('Issue 回执与 origin 或工单不符')
    known = record.number
  }

  function inspect(data,required = true) {
    const number = github ? data?.number : data?.iid
    const url = github ? data?.html_url : data?.web_url
    const content = github ? data?.body : data?.description
    if (!positive(number) || url !== base+number || (known && number !== known) ||
        (github ? data.pull_request : data.project_id !== repo.id) ||
        typeof data.title !== 'string' || (content !== null && typeof content !== 'string'))
      throw new IssueError('Issue 来源、编号或链接无效')
    if (!required && !data.title.startsWith(prefix) && !content?.includes(marker)) return
    if (data.title !== title || content !== body)
      throw new IssueError('Issue 工单已存在，但规格或内容不一致，请核对远端或另建变更工单')
    return {provider,number,url,digest}
  }

  // List by creation order, including closed issues. Search indexes can lag,
  // match a prefix of another ticket or silently omit older results.
  let issue
  if (known) issue = inspect(await api(endpoint+'/'+known))
  else {
    const sort = github ? 'sort=created&direction=asc' : 'scope=all&order_by=created_at&sort=asc'
    let last
    for (let page = 1; ; page++) {
      const rows = await api(endpoint+'?state=all&'+sort+'&per_page=100&page='+page)
      if (!Array.isArray(rows) || rows.length > 100) throw new IssueError('Issue 列表无效')
      for (const row of rows) {
        if (github && row?.pull_request) continue
        const match = inspect(row,false)
        if (!match) continue
        if (issue) throw new IssueError('远端存在重复 Issue，请人工核对')
        issue = match
      }
      if (rows.length < 100) break
      const next = github ? rows.at(-1).number : rows.at(-1).iid
      if (!positive(next) || next === last) throw new IssueError('Issue 分页异常')
      last = next
    }
  }
  if (!issue) {
    if (saved) throw new IssueError('Issue 创建结果未确认，请核对远端及本地待确认回执，禁止重复创建')
    // Pagination can take time. Recheck both remote URLs, then run the
    // synchronous policy guard without yielding before persisting intent.
    if (!same(await remote()) || !same(await remote('--push')))
      throw new IssueError('Issue 创建前 origin 已变更，请重新核对仓库')
    check()
    try {
      const result = beforeCreate?.()
      if (typeof result?.then === 'function') {
        Promise.resolve(result).catch(() => {})
        throw Error()
      }
      if (result === false) throw Error()
    } catch { throw new IssueError('Issue 创建前配置校验失败，请核对配置后重试') }
    check()
    publish(file,{pending:true,provider,base,digest},false)
    issue = inspect(await api(endpoint,github ? {title,body} : {title,description:body}))
    publish(file,issue,true)
  } else publish(file,issue,!!saved)
  check()
  return issue
}

export async function ensureIssue(root,policy,request,options = {}) {
  const {provider} = issuePolicy({issues:policy})
  if (provider === 'none') return {provider}
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) throw Error('工厂工作进程无权发布 Issue')
  try { return await sync(root,provider,request,options.exec ?? run) }
  catch (error) {
    if (error instanceof IssueError) throw error
    throw Error('Issue 同步失败，请核对规格和本地回执')
  }
}
