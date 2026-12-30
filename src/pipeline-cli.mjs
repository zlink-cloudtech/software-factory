import {execFileSync} from 'node:child_process'
import {readFileSync,lstatSync} from 'node:fs'
import {resolve,isAbsolute} from 'node:path'
import {parseArgs} from 'node:util'
import {createInterface} from 'node:readline/promises'
import {control,pipelinePolicy} from './pipelines.mjs'
import {createInvoker} from './invoke.mjs'
import {ROLES} from './contract.mjs'
import {knowledge} from './knowledge.mjs'

const guard = (ok,message)=>{ if (!ok) throw Error(message) }
const file = name=>{
  guard(typeof name==='string' && isAbsolute(name),'Expected an absolute private file path')
  const info = lstatSync(name)
  guard(info.isFile() && info.nlink===1 && !(info.mode & 0o077) && info.size<=65536,'Use a private regular file (0600)')
  return readFileSync(name,'utf8').trim()
}

export function trustedProject(root,config) {
  const {provider,repository} = pipelinePolicy(config)
  const command = (...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:'pipe',timeout:5000}).trim()
  const target = config.baseBranch
  guard(/^[a-z0-9][\w\-/\.]*$/i.test(target) && !target.includes('..') &&
    command('branch','--show-current')===target,'Switch to the configured trusted base branch')
  const source = command('show','refs/heads/'+target+':.factory/config.json')
  guard(source===readFileSync(resolve(root,'.factory/config.json'),'utf8').trim(),'Commit policy changes before starting')
  const host = provider==='gh'?'github.com':'gitlab.com'
  for (const flags of [[],['--push']]) {
    const url = command('remote','get-url',...flags,'--all','origin').replace(/\.git$/,'')
    guard(['https://'+host+'/','git@'+host+':','ssh://git@'+host+'/'].some(prefix=>
      (prefix+repository).toLowerCase()===url.toLowerCase()),'Origin does not match the configured project')
  }
}

export async function pipelineCommand(command,args,{root,loadConfig,loadTeam,signal,telemetry,print}) {
  const flags = {
    pipeline:{resume:{type:'string'},maintenance:{type:'boolean'},
      verified:{type:'string',multiple:true},reason:{type:'string'}},
    start:{scheduler:{type:'boolean'},roster:{type:'string'},port:{type:'string'},host:{type:'string'},cert:{type:'string'},key:{type:'string'}},
    worker:{id:{type:'string'},'token-file':{type:'string'},once:{type:'boolean'}},
  }
  const {values,positionals} = parseArgs({args,options:flags[command] ?? {},allowPositionals:true})
  if (values.maintenance) guard(positionals[0]==='repair' && values.resume,'Maintenance requires a repair checkpoint')
  if (values.resume!==undefined) guard(positionals[0]==='repair' && /^[0-9a-f]{40}$/.test(values.resume),'Expected a repair checkpoint SHA')
  if (values.verified || values.reason!==undefined)
    guard(positionals[0]==='acceptance' && values.verified?.length && values.reason?.trim() &&
      values.reason.length<=2000 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(values.reason),'Expected manual acceptance IDs and a short reason')
  const config = loadConfig()
  pipelinePolicy(config)
  const team = loadTeam(config.team ?? 'standard')
  if (['start','worker','development'].includes(command) || config.pipelines.delivery?.escalation==='agent')
    guard(ROLES.every(role=>{
      const entry = team.roles?.[role]
      return typeof entry==='string' ? entry.trim() : typeof entry?.prompt==='string' && entry.prompt.trim()
    }),'Missing team role prompt')
  const invokeFor = settings=>createInvoker(root,settings,team,()=>{
    const result = knowledge(root,settings,'',{strict:true,disclosure:'progressive'})
    telemetry.record({pipeline:'development',stage:'knowledge',ok:true})
    return result
  })
  const ctrl = control(root,{...config,telemetry},{
    signal,invokeFor,readConfig:()=>{
      const current = loadConfig()
      trustedProject(root,current)
      return {...current,telemetry}
    },
    escalate:async summary=>{
      const answer = await createInvoker(root,config,team)({role:'approve',cwd:root,attempt:1,round:0,
        escalation:summary,ticket:{id:'risk-review',kind:'software'},signal})
      const risk = JSON.parse(answer.text)
      guard(typeof risk?.requiresHuman==='boolean','Invalid agent advice')
      return risk
    }
  })
  const [action,key,fence] = positionals
  if (command==='pipeline' && action==='status' && positionals.length===1) return print(ctrl.status())
  trustedProject(root,config)
  if (command==='pipeline' && action==='repair' && positionals.length===4) {
    guard(/^[1-9][0-9]*$/.test(key) && /^[0-9a-f]{40}$/.test(fence),'Expected PR number and exact head')
    const result=await ctrl.repair(Number(key),fence,file(positionals[3]),values.resume,values.maintenance)
    if (result.status!=='repaired') process.exitCode=1
    return print(result)
  }
  if (command==='pipeline' && action==='acceptance' && positionals.length===5) {
    const [,number,head,base,revision] = positionals
    guard(/^[1-9]\d*$/.test(number) && Number.isSafeInteger(Number(number)) &&
      [head,base].every(value=>/^[a-f0-9]{40}$/.test(value)) && /^[a-f0-9]{64}$/.test(revision),
    'Expected PR number, full head, integration base and Issue revision')
    if (values.verified) {
      guard(values.verified.every(id=>/^(?:AC[1-9]\d*|scope)$/.test(id)),'Invalid acceptance ID')
      guard(process.stdin.isTTY && process.stderr.isTTY,'Manual acceptance requires a local interactive terminal')
      const terminal = createInterface({input:process.stdin,output:process.stderr})
      const confirm = 'acceptance '+number+' '+head.slice(0,12)
      try {
        const response = await terminal.question([
          '确认已逐项复现并观察到预期结果 · '+values.verified.join(', '),
          'PR '+number+' · 候选 '+head+' · 基线 '+base,
          'Issue 修订 '+revision,
          '验证说明 '+values.reason,
          '确认请输入 '+confirm+'，其他输入取消\n> '
        ].join('\n'))
        guard(response===confirm,'已取消，未记录验收结果')
      } finally { terminal.close() }
    }
    const result = await ctrl.accept(Number(number),head,base,revision,values)
    if (result.status==='blocked') process.exitCode=1
    return print(result)
  }
  if (command==='pipeline' && ['retry','cancel'].includes(action) && positionals.length===3)
    return print(ctrl.reconcile(key,action,Number(fence)))
  if (command==='scan' && !positionals.length) return print(await ctrl.scanOnce())
  if (command==='delivery' && action==='scan' && positionals.length===1) return print(await ctrl.deliver())
  if (command==='development' && action==='run' && positionals.length===1) return print(await ctrl.start({once:true}))
  if (command==='start' && !positionals.length) {
    const {scheduler,roster,host,cert,key,port='4319'} = values
    let remote
    if (roster) {
      guard(/^\d+$/.test(port) && Number(port)<=65535 && !!cert===!!key,'Invalid listener settings')
      const raw = file(roster)
      let workers
      try { workers = JSON.parse(raw) } catch { throw Error('Invalid private worker roster') }
      guard(Array.isArray(workers) && workers.every(w=>w && typeof w==='object' && w.id!=='local'),'Invalid worker roster')
      remote = {workers,port:Number(port),host,tls:cert ? {cert:readFileSync(cert),key:file(key)} : undefined}
    } else guard(!scheduler && !Object.keys(values).length,'Remote scheduling requires --roster')
    return print(await ctrl.start({local:!scheduler,remote,report:print}))
  }
  if (command==='worker' && action==='connect' && positionals.length===2) {
    const token = file(values['token-file'])
    return print(await ctrl.connect({url:key,id:values.id,token,once:values.once}))
  }
  throw Error('Invalid pipeline command. Run factory help')
}
