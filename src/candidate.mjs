// Transport a single inspected commit. No checkout, refs, hooks or worker-chosen
// Git arguments are needed to reconstruct it on the coordinator.
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {gate} from './engine.mjs'
import {validId} from './storage.mjs'

const limit = 1024*1024
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
function check(ok) {
  if (!ok) throw Error('Invalid candidate')
}
function decode(value) {
  check(typeof value === 'string' && value.length && value.length < limit)
  const bytes = Buffer.from(value,'base64')
  check(bytes.toString('base64') === value)
  return bytes
}

function gitAt(root,index) {
  // In particular, do not inherit an alternate object store, worktree or index.
  const env = {PATH:process.env.PATH,HOME:process.env.HOME,GIT_NO_REPLACE_OBJECTS:'1',
    GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}
  if (index) env.GIT_INDEX_FILE = index
  return (args,input)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',
    '-c','core.splitIndex=false','-c','core.sparseCheckout=false',...args],{
    cwd:root,env,input,timeout:30000,maxBuffer:limit,stdio:['pipe','pipe','pipe']
  })
}

function verify(git,result,{id,base}) {
  const {head,tree,commit} = result
  validId(id)
  if (Object.hasOwn(result,'id')) check(result.id === id)
  check(Buffer.byteLength(JSON.stringify(result)) < limit && result.base === base &&
    oid(base) && oid(head) && oid(tree) && head.length === base.length && tree.length === base.length)
  check(git(['cat-file','-t',base]).toString() === 'commit\n')
  const raw = decode(commit)
  check(git(['hash-object','-t','commit','--stdin'],raw).toString().trim() === head)
  // Match the exact header layout emitted by the engine. Extra parents, tags,
  // trailers, hidden messages and ambiguous headers cannot cross this boundary.
  const [treeLine,parent,author,committer,blank,message,end,...extra] = raw.toString().split('\n')
  const identity = /^[^<>\x00-\x1f]+ <[^<>\x00-\x1f]+> [0-9]+ [+-][0-9]{4}$/
  const prefix = 'factory('+id+'): '
  check(treeLine === 'tree '+tree && parent === 'parent '+base &&
    author?.startsWith('author ') && identity.test(author.slice(7)) &&
    committer?.startsWith('committer ') && identity.test(committer.slice(10)) &&
    blank === '' && message?.startsWith(prefix) && /^(build|repair [1-9]\d*)$/.test(message.slice(prefix.length)) &&
    end === '' && !extra.length)
  return raw
}

function changes(root,git,{base,head},protectedPaths) {
  const paths = git(['diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,head,'--'])
  const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(paths)
  for (const file of text.split('\0').slice(0,-1)) {
    check(!/[\\\x00-\x1f\x7f]/.test(file) && !file.split('/').some(part=>/^($|\.{1,2}|\.git)$/i.test(part)))
  }
  gate(root,protectedPaths,[base,head])
}

export function packageCandidate(root,{base,head,id,tree}) {
  try {
    check(oid(base) && oid(head))
    const git = gitAt(root)
    const result = {base,head,tree:tree ?? git(['rev-parse',head+'^{tree}']).toString().trim(),
      commit:git(['cat-file','commit',head]).toString('base64'),
      patch:git(['diff','--binary','--full-index','--no-color','--no-renames','--no-ext-diff',
        '--no-textconv','--src-prefix=a/','--dst-prefix=b/',base,head,'--']).toString('base64')}
    verify(git,result,{base,id})
    changes(root,git,result,[])
    return result
  } catch { throw Error('Cannot package development candidate') }
}

export function acceptCandidate(root,result,{base,id,protectedPaths=[]}) {
  const dir = mkdtempSync(join(tmpdir(),'factory-candidate-'))
  try {
    const git = gitAt(root,join(dir,'index'))
    const raw = verify(git,result,{base,id})
    const {head,tree,patch} = result
    git(['read-tree',base])
    git(['apply','--cached','--whitespace=nowarn','-p1','-'],decode(patch))
    check(git(['write-tree']).toString().trim() === tree)
    check(git(['hash-object','-w','-t','commit','--stdin'],raw).toString().trim() === head)
    changes(root,git,result,protectedPaths)
    return {head,base}
  } catch {
    // Git errors can contain paths, patch contents and private identity data.
    throw Error('Development candidate verification failed')
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
