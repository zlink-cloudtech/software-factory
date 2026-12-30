import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmdirSync} from 'node:fs'
import {join} from 'node:path'
import {withoutApprovalKeys} from './approval.mjs'
import {check,checkEnvironment,clean} from './engine.mjs'
import {acceptanceResult,commandPassed,readAcceptance,writeAcceptance} from './acceptance.mjs'

const oid = value => typeof value==='string' && /^[a-f0-9]{40}$/.test(value)
const requireEvidence = (ok,message) => { if (!ok) throw Error(message) }
const git = (cwd,...args) => execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{
  cwd,encoding:'utf8',stdio:'pipe',timeout:60000,env:{...withoutApprovalKeys(process.env),
    GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}
}).trim()

export function mergedAcceptanceBase(root,{base,head,mergeCommit}) {
  const first = git(root,'rev-parse','--verify',mergeCommit+'^1')
  if (head!==mergeCommit || !oid(base)) return first
  git(root,'merge-base','--is-ancestor',base,head)
  return base
}

export function mergedAcceptanceResult(root,row,identity,mergeCommit) {
  const result = acceptanceResult(row,identity.ids)
  if (result.status!=='verified') return result
  return git(root,'rev-parse','--verify',mergeCommit+'^{tree}')===row.tree
    ? result : {status:'blocked',reason:'acceptance-merge-tree-changed'}
}

export async function collectAcceptance(root,store,config,identity,ref,{verified=[],reason,actor,signal,revalidate}) {
  const {head,base} = ref
  requireEvidence([head,base].every(oid),'Expected the full candidate head and integration base')
  requireEvidence(new Set(verified).size===verified.length && verified.every(id=>
    identity.ids.includes(id) && !identity.commands.has(id)),'Expected distinct manual acceptance IDs')
  if (verified.length) requireEvidence(actor && typeof reason==='string' && reason.trim() &&
    reason.length<=2000 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(reason),'Expected a short manual verification record')
  const previous = readAcceptance(store,identity)
  const tree = git(root,'merge-tree','--write-tree',base,head)
  requireEvidence(oid(tree),'Invalid integration tree')
  if (ref.mergeCommit) requireEvidence(tree===git(root,'rev-parse',ref.mergeCommit+'^{tree}'),
    'PR merged with a different tree')
  const parents = base===head ? ['-p',base] : ['-p',base,'-p',head]
  const tested = git(root,'-c','user.name=Factory','-c','user.email=factory@localhost',
    'commit-tree',tree,...parents,'-m','Factory acceptance verification')
  const env = checkEnvironment(config.checkEnv ?? [])
  const timeout = config.checkTimeoutMs ?? 300000
  async function run(argv) {
    signal?.throwIfAborted()
    const dir = mkdtempSync(join(store.dir,'acceptance-work-'))
    const cwd = join(dir,'tree')
    try {
      git(root,'worktree','add','--detach',cwd,tested)
      try {
        const result = await check(cwd,argv,timeout,signal,env).catch(error=>{
          if (!['ENOENT','EACCES','ENOEXEC'].includes(error.code)) throw error
          return {ok:false,code:null,timedOut:false}
        })
        const {ok,code,signal:exitSignal,timedOut} = result
        clean(cwd,tested)
        signal?.throwIfAborted()
        return {ok,code,signal:exitSignal,timedOut}
      } finally { git(root,'worktree','remove',cwd) }
    } finally {
      try { rmdirSync(dir) } catch (error) { if (error.code!=='ENOTEMPTY') throw error }
    }
  }
  // A retry can be interrupted or reveal a regression. In either case
  // delivery must stop using a previously successful test result.
  await revalidate()
  writeAcceptance(store,identity,{tree,collecting:true,integration:{ok:false},criteria:identity.ids.map(id=>
    identity.commands.has(id) ? {id,source:'command',result:{ok:false}} :
      {id,source:'manual',confirmation:previous?.tree===tree
        ? previous.criteria.find(row=>row.id===id).confirmation : null})})
  const integration = await run(config.check)
  const criteria = []
  for (const id of identity.ids) {
    const argv = identity.commands.get(id)
    if (argv) {
      const result = commandPassed(integration) ? await run(argv) : {ok:false,skipped:true}
      criteria.push({id,source:'command',result})
      continue
    }
    const prior = previous?.tree===tree ? previous.criteria.find(row=>row.id===id)?.confirmation : null
    const confirmation = commandPassed(integration) && verified.includes(id)
      ? {actor,at:new Date().toISOString(),reason:reason.trim()} : prior ?? null
    criteria.push({id,source:'manual',confirmation})
  }
  const row = {tree,integration,criteria}
  await revalidate()
  signal?.throwIfAborted()
  writeAcceptance(store,identity,row)
  return acceptanceResult(row,identity.ids)
}
