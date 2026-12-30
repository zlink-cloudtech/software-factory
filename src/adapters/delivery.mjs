// Trusted CLI transport. Never pass review text, diffs or arbitrary hostnames
// to a command. Only idempotent reads can be retried here.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {withoutApprovalKeys} from '../approval.mjs'
import {github} from './delivery-gh.mjs'
import {gitlab} from './delivery-glab.mjs'

export const positive = n => Number.isSafeInteger(n) && n > 0
export const sha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s)
export class DeliveryHold extends Error {}
export function check(ok,reason='incomplete-evidence') {
  if (!ok) throw new DeliveryHold(reason)
}

const execute = promisify(execFile)
async function run(cmd,args,cwd,{signal}) {
  const {stdout} = await execute(cmd,args,{cwd,signal,encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024,
    stdio:['ignore','pipe','pipe'],env:{...withoutApprovalKeys(process.env),
      GH_PROMPT_DISABLED:'1',GLAB_PROMPT_DISABLED:'1',GIT_TERMINAL_PROMPT:'0'}})
  return stdout
}

export function deliveryAdapter(root,{baseBranch,pipelines},exec=run,signal) {
  const {provider,repository,operators} = pipelines
  const gh = provider === 'gh'
  check((gh || provider === 'glab') && typeof repository === 'string' &&
    /^[\w.-]+(?:\/[\w.-]+)+$/.test(repository) &&
    !repository.split('/').some(p=>['.','..'].includes(p)) &&
    (!gh || repository.split('/').length === 2) &&
    typeof baseBranch === 'string' && baseBranch.length &&
    Array.isArray(operators) && operators.length && operators.every(x=>typeof x === 'string' && x),
    'configuration')
  const host = gh ? 'github.com' : 'gitlab.com'
  const prefix = gh ? 'repos/'+repository : 'projects/'+encodeURIComponent(repository)
  async function api(path,method='GET',fields={},write=method!=='GET') {
    const args = ['api','--hostname',host,'--method',method,
      path.startsWith('/') || path === '' ? prefix+path : path,
      ...Object.entries(fields).flatMap(([name,value])=>['-f',name+'='+value])]
    for (let i=0;;i++) {
      try {
        signal?.throwIfAborted()
        const result = JSON.parse(await exec(provider,args,root,{signal}))
        if (result?.errors) throw new DeliveryHold('incomplete-evidence')
        return result
      } catch (error) {
        if (error instanceof DeliveryHold) throw error
        const transient = /\b(429|50[0234]|ETIMEDOUT|ECONNRESET|EAI_AGAIN)\b|timed out/i.test(
          [error.code,error.stderr].join(' '))
        if (write || !transient || i>=2)
          throw new DeliveryHold(transient ? 'infrastructure' : 'api-unavailable')
        await delay(100 * 2**i,undefined,{signal})
      }
    }
  }
  async function page(path) {
    const rows = []
    for (let index=1;index<=30;index++) {
      const part = await api(path+(path.includes('?')?'&':'?')+'per_page=100&page='+index)
      check(Array.isArray(part) && part.length<=100,'incomplete-page')
      rows.push(...part)
      if (part.length<100) return rows
    }
    throw new DeliveryHold('incomplete-page')
  }
  const allowed = login => typeof login==='string' && operators.some(op=>op.toLowerCase()===login.toLowerCase())
  const driver = (gh ? github : gitlab)({api,page,repository,baseBranch,allowed,ownerSelfReview:pipelines.delivery?.ownerSelfReview===true})
  async function authorized(item,label) {
    if (!item.labels.includes(label)) return
    const events = item.events.filter(e=>e.label===label)
    check(new Set(events.map(e=>e.id)).size===events.length,'label-history')
    const timed = events.some(e=>e.at!==undefined)
    if (timed) check(events.every(e=>Number.isFinite(Date.parse(e.at))),'label-history')
    const [event] = events.sort((a,b)=>(timed && Date.parse(b.at)-Date.parse(a.at)) || b.id-a.id)
    if (event?.added && allowed(event.actor) && (!driver.operator || await driver.operator(event))) return event.id
  }
  async function admission(number) {
    const item = await driver.read(number)
    check(item.open && item.draft === false && sha(item.head),'ineligible')
    check(typeof item.sourceBranch==='string' && item.sourceBranch.length<=255 &&
      !/[\\\s\x00-\x1f\x7f]/.test(item.sourceBranch),'identity')
    check(Array.isArray(item.labels) && item.labels.includes('factory:merge'),'label-revoked')
    item.events = await driver.events(number)
    check(item.events.every(e=>positive(e.id)),'label-history')
    const grant = await authorized(item,'factory:merge')
    check(grant,'unauthorized')
    const repair = await authorized(item,'factory:repair')
    return {item,grant,repair}
  }
  async function inspect(number) {
    const {item,grant,repair} = await admission(number)
    const dependencies = []
    check(typeof item.body==='string')
    for (const line of item.body.split(/\r?\n/)) {
      if (!/^\s*depends[ -]on\b/i.test(line)) continue
      const list = /^\s*depends[ -]on:?\s+(#\d+(?:[\s,]+#\d+)*)\s*$/i.exec(line)
      check(list,'dependency')
      for (const id of list[1].match(/\d+/g).map(Number)) {
        check(positive(id) && id!==number && dependencies.length<20,'dependency')
        check(sha((await driver.read(id)).mergeCommit),'dependency')
        dependencies.push(id)
      }
    }
    const gates = await driver.inspect(item)
    if (repair && ['ci-failed','conflict'].includes(gates.problem)) {
      const {head,sourceBranch} = item
      check(/^[a-z0-9_][a-z0-9._/-]*$/i.test(sourceBranch) && !sourceBranch.includes('..') &&
        !sourceBranch.split('/').some(part=>!part || part.startsWith('.') || part.endsWith('.lock')),'repair-source')
      await driver.repairSource({sourceBranch,head,base:gates.base})
    }
    const current = await admission(number)
    check(current.grant===grant && current.repair===repair && current.item.head===item.head &&
      current.item.sourceBranch===item.sourceBranch && current.item.body===item.body && driver.unchanged(item,current.item),'stale')
    return {number,head:item.head,sourceBranch:item.sourceBranch,body:item.body,grant,repair,dependencies,...gates}
  }
  async function grant(item) {
    if (!item.open || item.draft!==false || !item.labels?.includes('factory:merge')) return
    item.events = await driver.events(item.number)
    check(item.events.every(e=>positive(e.id)),'label-history')
    return authorized(item,'factory:merge')
  }
  async function reviewRepair({number,head,base,sourceBranch}) {
    const {item,grant,repair} = await admission(number)
    // An out-of-date PR can report the original base SHA. repairSource checks the live, protected ref.
    check(gh && sha(base) && positive(repair) && item.head===head && item.sourceBranch===sourceBranch &&
      item.pr.auto_merge===null,'repair-authorization')
    await driver.repairSource({sourceBranch,head,base})
    return {grant,repair}
  }
  async function operatorIdentity() {
    const user = await api('user')
    const name = gh ? user?.type==='User' && user.login
      : user?.state==='active' && user.bot===false && user.username
    check(allowed(name),'acceptance-operator')
    return name
  }
  return {...driver,inspect,grant,reviewRepair,operatorIdentity}
}
