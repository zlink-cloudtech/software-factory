// Outbound polling only. The coordinator binds a credential to a fixed roster.
// The worker invokes a local callback, never a command supplied over the wire.
import {createServer} from 'node:http'
import {createServer as createSecureServer} from 'node:https'
import {once as listening} from 'node:events'
import {timingSafeEqual,createHash} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {candidateJSON,workerTeams} from './scheduler.mjs'

const loopback = host => ['127.0.0.1','::1','[::1]'].includes(host)
const digest = value => createHash('sha256').update(value).digest()
const valid = (id,token) => typeof id === 'string' && /^[a-z0-9._-]{1,128}$/i.test(id) &&
  typeof token === 'string' && /^[!-~]{24,1024}$/.test(token)
const routes = new Set(['/claim','/heartbeat','/complete','/quarantine'])

async function body(stream,limit) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    if ((size += chunk.length) > limit) throw Error('Payload too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export async function serveWorkers(queue,{workers,host='127.0.0.1',port=0,tls,waitMs=20000,beforeClaim}={}) {
  if (host === 'localhost') host = '127.0.0.1'
  if (!loopback(host) && !tls) throw Error('Non-loopback workers require TLS')
  if (!Array.isArray(workers) || !workers.length || !Number.isInteger(waitMs) || waitMs<0 || waitMs>30000)
    throw Error('Invalid worker service configuration')
  const roster = new Map()
  for (const {id,teams,token} of workers) {
    if (id==='local' || !valid(id,token) || roster.has(id) || [...roster.values()].some(w=>timingSafeEqual(w.auth,digest(token))))
      throw Error('Invalid or duplicate worker credentials')
    roster.set(id,{teams:workerTeams(teams),auth:digest(token)})
  }

  async function poll(id,res) {
    queue.register({id,teams:roster.get(id).teams})
    const end = Date.now()+waitMs
    const stop = new AbortController()
    res.once('close',()=>stop.abort())
    while (!res.destroyed) {
      const lease = queue.claim(id)
      if (lease) {
        try {
          if (beforeClaim && await beforeClaim(lease) === false) throw Error()
          if (res.destroyed) throw Error()
          // Admission may wait on the tracker. Re-check ownership before delivery.
          const renewal = queue.heartbeat(id,lease.token)
          return {...lease,...renewal}
        } catch {
          queue.quarantine(id,lease.token)
          throw Error('Admission failed')
        }
      }
      const remaining = end-Date.now()
      if (remaining <= 0) return null
      await sleep(Math.min(remaining,500),undefined,{signal:stop.signal})
    }
  }

  async function handle(req,res) {
    const respond = (status,data=null)=>{
      if (res.destroyed) return
      res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'})
      res.end(JSON.stringify(data))
    }
    const id = req.headers['x-factory-worker']
    const member = roster.get(id)
    const auth = req.headers.authorization
    if (!member || !auth?.startsWith('Bearer ') || !timingSafeEqual(member.auth,digest(auth.slice(7))))
      return respond(401)
    if (req.method !== 'POST' || !routes.has(req.url)) return respond(404)
    try {
      const {token,result} = await body(req,1024*1024+256)
      if (req.url === '/claim') return respond(200,await poll(id,res))
      if (typeof token !== 'string') return respond(400)
      if (req.url === '/heartbeat') return respond(200,queue.heartbeat(id,token))
      if (req.url === '/quarantine') {
        queue.quarantine(id,token)
        return respond(200)
      }
      const json = candidateJSON(result)
      if (json.includes(auth.slice(7)) || json.includes(token)) return respond(400)
      const record = queue.complete(id,token,result)
      return respond(200,{key:record.issue.key,state:record.state})
    } catch { respond(409) }
  }

  const server = tls ? createSecureServer(tls,handle) : createServer(handle)
  server.requestTimeout = 30000
  server.listen(port,host)
  await listening(server,'listening')
  return server
}

export async function runWorker({url,id,token,execute,once=false,signal,heartbeatMs=15000}) {
  if (!valid(id,token) || typeof execute !== 'function' || !Number.isInteger(heartbeatMs) || heartbeatMs<1)
    throw Error('Invalid worker configuration')
  let base
  try { base = new URL(url) } catch { throw Error('Invalid worker URL') }
  if (base.hostname === 'localhost') base.hostname = '127.0.0.1'
  if (base.username || base.password || base.search || base.hash ||
      !(base.protocol === 'https:' || (base.protocol === 'http:' && loopback(base.hostname))))
    throw Error('Worker URL requires TLS outside loopback and no credentials')
  if (!base.pathname.endsWith('/')) base.pathname += '/'

  async function send(path,data,abort=signal,timeout=15000) {
    const deadline = AbortSignal.timeout(timeout)
    let response
    try {
      response = await fetch(new URL(path,base),{method:'POST',redirect:'error',
        signal:abort ? AbortSignal.any([abort,deadline]) : deadline,
        headers:{'content-type':'application/json','x-factory-worker':id,authorization:'Bearer '+token},
        body:JSON.stringify(data)})
      if (response.ok) return await body(response.body,4*1024*1024)
      await response.body?.cancel()
    } catch { /* Never include request bodies, headers or remote text in diagnostics. */ }
    if (response?.status === 401) throw Error('Worker authentication failed')
    throw Error('Worker request failed')
  }

  async function work(lease) {
    const stop = new AbortController()
    const task = signal ? AbortSignal.any([signal,stop.signal]) : stop.signal
    const interval = Math.max(1,Math.min(heartbeatMs,Math.floor(lease.leaseMs/3)))
    const ticket = {token:lease.token}
    const keepAlive = (async()=>{
      try {
        while (!task.aborted) {
          await sleep(interval,undefined,{signal:task})
          await send('heartbeat',ticket,task,interval)
        }
      } catch { stop.abort() }
    })()
    try {
      task.throwIfAborted()
      const result = await execute(lease,task)
      task.throwIfAborted()
      const json = candidateJSON(result)
      if (json.includes(token) || json.includes(ticket.token)) throw Error()
      stop.abort()
      await keepAlive
      return await send('complete',{...ticket,result})
    } catch {
      stop.abort()
      await keepAlive
      // A lost completion response may already have consumed this token.
      await send('quarantine',ticket,null,3000).catch(()=>{})
      throw Error('Worker execution or lease failed')
    }
  }

  while (!signal?.aborted) {
    try {
      const lease = await send('claim',{},signal,60000)
      const receipt = lease && await work(lease)
      if (once) return receipt
    } catch (error) {
      if (signal?.aborted) break
      if (once || error.message === 'Worker authentication failed') throw error
      await sleep(2000,undefined,{signal}).catch(()=>{})
    }
  }
  return null
}
