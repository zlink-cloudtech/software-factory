import test from 'node:test'
import assert from 'node:assert/strict'
import { telemetry, endpoints } from '../src/telemetry.mjs'

const ENDPOINT = 'https://otel.example.test:4318'
const traceId = '0af7651916cd43dd8448eb211c80319c'
const parentSpanId = 'b7ad6b7169203331'
const spanId = '00f067aa0ba902b7'

function recorder(responses = []) {
  const calls = []
  const fetch = async (url,init) => {
    calls.push({url,init,body:JSON.parse(init.body)})
    const next = responses.length ? responses.shift() : 200
    if (next instanceof Error) throw next
    if (next === 'hang') return new Promise(() => {})
    return {status:next}
  }
  return {calls,fetch,bySignal:s => calls.filter(c => c.url.endsWith(`/v1/${s}`))}
}

const quick = {timeoutMs:50,backoffMs:0}
const attrs = list => Object.fromEntries(list.map(a => [a.key,Object.values(a.value)[0]]))
const metricsOf = call => call.body.resourceMetrics[0].scopeMetrics[0].metrics
const metric = (call,name) => metricsOf(call).find(m => m.name === name)

test('no endpoint means no network and a resolved flush',async () => {
  let called = false
  const t = telemetry({env:{},fetch:() => { called = true }})
  t.record({pipeline:'development',stage:'build',agent:'codex',ok:true,durationMs:5})
  assert.deepEqual(await t.flush(),{ok:true,pending:0,dropped:0})
  assert.equal(called,false)
})

test('endpoint address constraints',() => {
  assert.equal(endpoints(undefined),null)
  assert.equal(endpoints(''),null)
  assert.equal(endpoints('not a url'),null)
  assert.equal(endpoints('http://collector.example:4318'),null,'remote plaintext rejected')
  assert.equal(endpoints('https://user:pw@collector.example'),null,'userinfo rejected')
  assert.equal(endpoints('https://collector.example?token=x'),null,'query rejected')
  assert.equal(endpoints('https://collector.example#x'),null)
  assert.equal(endpoints('ftp://collector.example'),null)
  assert.equal(endpoints('file:///tmp/x'),null)
  assert.deepEqual(endpoints('http://localhost:4318/'),{
    metrics:'http://localhost:4318/v1/metrics',traces:'http://localhost:4318/v1/traces',
    logs:'http://localhost:4318/v1/logs'})
  assert.equal(endpoints('http://127.0.0.1:4318').traces,'http://127.0.0.1:4318/v1/traces')
  assert.equal(endpoints('https://c.example/otlp').logs,'https://c.example/otlp/v1/logs')
})

test('invalid env endpoint and OTEL_SDK_DISABLED stay offline',async () => {
  for (const env of [{OTEL_EXPORTER_OTLP_ENDPOINT:'http://remote.example'},
    {OTEL_EXPORTER_OTLP_ENDPOINT:ENDPOINT,OTEL_SDK_DISABLED:'true'}]) {
    const {calls,fetch} = recorder()
    const t = telemetry({env,fetch})
    t.record({pipeline:'delivery',stage:'merge',agent:'orca',ok:true})
    await t.flush()
    assert.equal(calls.length,0)
  }
})

test('sends OTLP/HTTP JSON metrics, traces and logs with trace correlation',async () => {
  const {calls,fetch,bySignal} = recorder()
  const t = telemetry({env:{OTEL_EXPORTER_OTLP_ENDPOINT:ENDPOINT},fetch,now:() => 1_700_000_000_000,...quick})
  t.record({pipeline:'development',stage:'build',agent:'codex',ok:false,durationMs:1500,errorCode:'timeout',
    usage:{inputTokens:100,outputTokens:20,cachedInputTokens:30,steps:4},traceId,spanId,parentSpanId,depth:3,waitMs:40})
  assert.deepEqual(await t.flush(),{ok:true,pending:0,dropped:0})
  assert.equal(calls.length,3)
  for (const c of calls) {
    assert.equal(c.init.method,'POST')
    assert.equal(c.init.headers['content-type'],'application/json')
    assert.ok(c.init.signal instanceof AbortSignal)
  }

  const span = bySignal('traces')[0].body.resourceSpans[0].scopeSpans[0].spans[0]
  assert.equal(span.traceId,traceId)
  assert.equal(span.spanId,spanId)
  assert.equal(span.parentSpanId,parentSpanId)
  assert.equal(span.name,'factory.build')
  assert.deepEqual(span.status,{code:2})
  assert.equal(span.endTimeUnixNano,'1700000000000000000')
  assert.equal(span.startTimeUnixNano,'1699999998500000000')
  assert.equal(attrs(span.attributes)['factory.usage.inputTokens'],'100')
  assert.equal(attrs(span.attributes)['error.type'],'timeout')

  const log = bySignal('logs')[0].body.resourceLogs[0].scopeLogs[0].logRecords[0]
  assert.equal(log.traceId,traceId)
  assert.equal(log.spanId,spanId)
  assert.equal(log.severityText,'ERROR')

  const m = bySignal('metrics')[0]
  assert.equal(m.body.resourceMetrics[0].resource.attributes[0].key,'service.name')
  const runs = metric(m,'factory.stage.runs')
  assert.equal(runs.sum.aggregationTemporality,1)
  assert.equal(runs.sum.isMonotonic,true)
  assert.deepEqual(attrs(runs.sum.dataPoints[0].attributes),{'factory.pipeline':'development',
    'factory.stage':'build','factory.agent':'codex','factory.ok':false,'error.type':'timeout'})
  assert.equal(metric(m,'factory.usage.input_tokens').sum.dataPoints[0].asInt,'100')
  assert.equal(metric(m,'factory.usage.steps').sum.dataPoints[0].asInt,'4')
  const h = metric(m,'factory.stage.duration').histogram.dataPoints[0]
  assert.equal(h.count,'1')
  assert.equal(h.sum,1500)
  assert.equal(h.bucketCounts.length,h.explicitBounds.length + 1)
  assert.equal(metric(m,'factory.queue.depth').gauge.dataPoints[0].asInt,'3')
  assert.equal(metric(m,'factory.queue.wait').histogram.dataPoints[0].sum,40)
})

test('unknown counters are omitted, never reported as zero',async () => {
  const {fetch,bySignal} = recorder()
  const t = telemetry({endpoint:ENDPOINT,fetch,...quick})
  t.record({pipeline:'planning',stage:'spec',agent:'dsh',ok:true,
    usage:{inputTokens:7,outputTokens:null,cachedInputTokens:'4',steps:-1}})
  t.record({pipeline:'planning',stage:'spec',agent:'dsh',ok:true,usage:{steps:0}})
  t.record({pipeline:'planning',stage:'tech',agent:'dsh',ok:true})
  await t.flush()
  const m = bySignal('metrics')[0]
  const points = name => metric(m,name)?.sum.dataPoints ?? []
  assert.equal(points('factory.usage.input_tokens').length,1)
  assert.equal(points('factory.usage.input_tokens')[0].asInt,'7')
  assert.equal(metric(m,'factory.usage.output_tokens'),undefined)
  assert.equal(metric(m,'factory.usage.cached_input_tokens'),undefined)
  assert.deepEqual(points('factory.usage.steps').map(p => p.asInt),['0'],'explicit zero kept')
  assert.equal(metric(m,'factory.stage.duration'),undefined,'missing duration not sent as 0')
  assert.equal(points('factory.stage.runs').length,2)
  const spans = bySignal('traces')[0].body.resourceSpans[0].scopeSpans[0].spans
  const keys = spans[2].attributes.map(a => a.key)
  assert.ok(!keys.some(k => k.startsWith('factory.usage.')))
})

test('only whitelisted dimensions leave the process',async () => {
  const {calls,fetch} = recorder()
  const t = telemetry({endpoint:ENDPOINT,fetch,...quick})
  t.record({pipeline:'/Users/alice/secret-repo',stage:'Fix login for ACME',agent:'invalid-agent-label',
    ok:true,errorCode:'ENOENT: /home/alice/.ssh/id_rsa',title:'Secret title',prompt:'body text',
    path:'/etc/passwd',token:'ghp_abcdef',traceId:'../../etc',spanId:'zzzz',parentSpanId:'x',
    usage:{inputTokens:1,secret:'shh-value'},extra:{password:'hunter2'}})
  t.record({pipeline:'delivery',stage:'publish',agent:'orca',ok:false,errorCode:'ECONNRESET'})
  await t.flush()
  const wire = calls.map(c => c.init.body).join('\n')
  for (const leak of ['alice','secret','ACME','invalid-agent-label','id_rsa','Secret title','body text',
    'passwd','shh-value','ghp_','hunter2','../','zzzz','ENOENT','ECONNRESET'])
    assert.ok(!wire.includes(leak),`leaked ${leak}`)
  const span = calls.find(c => c.url.endsWith('/v1/traces')).body.resourceSpans[0].scopeSpans[0].spans
  assert.deepEqual(attrs(span[0].attributes),{'factory.pipeline':'other','factory.stage':'other',
    'factory.agent':'other','factory.ok':true,'error.type':'other','factory.usage.inputTokens':'1'})
  assert.match(span[0].traceId,/^[0-9a-f]{32}$/)
  assert.match(span[0].spanId,/^[0-9a-f]{16}$/)
  assert.equal(span[0].parentSpanId,undefined)
  assert.equal(attrs(span[1].attributes)['error.type'],'network')
  const allowed = new Set(['factory.pipeline','factory.stage','factory.agent','factory.ok','error.type',
    'factory.usage.inputTokens','factory.usage.outputTokens','factory.usage.cachedInputTokens',
    'factory.usage.steps','factory.wait_ms','factory.queue.depth','factory.duration_ms','service.name'])
  for (const m of wire.matchAll(/"key":"([^"]+)"/g)) assert.ok(allowed.has(m[1]),m[1])
})

test('accepts every whitelisted stage, pipeline and agent',async () => {
  const {fetch,bySignal} = recorder()
  const t = telemetry({endpoint:ENDPOINT,fetch,maxQueue:100,...quick})
  const stages = ['spec','build','review','repair','integrate','scan','claim','dispatch','heartbeat',
    'publish','merge','gate','queue','decision','knowledge','tool']
  const pipelines = ['planning','development','delivery']
  const agents = ['codex','dsh','orca']
  stages.forEach((stage,i) => t.record({stage,pipeline:pipelines[i % 3],agent:agents[i % 3],ok:true}))
  await t.flush()
  const spans = bySignal('traces').flatMap(c => c.body.resourceSpans[0].scopeSpans[0].spans)
  assert.deepEqual(spans.map(s => attrs(s.attributes)['factory.stage']),stages)
  assert.ok(spans.every(s => attrs(s.attributes)['factory.agent'] !== 'other'))
})

test('record is synchronous and never throws',() => {
  const t = telemetry({endpoint:ENDPOINT,fetch:() => { throw new Error('boom') },...quick})
  const hostile = {get stage() { throw new Error('getter') }}
  for (const input of [undefined,null,42,'x',hostile,{usage:null},{usage:{get steps() { throw 1 }}}])
    assert.equal(t.record(input),undefined)
  assert.doesNotThrow(() => telemetry({env:null}).record({}))
  assert.doesNotThrow(() => telemetry({timeoutMs:'x',retries:-5,maxQueue:0}).record({}))
})

test('queue overflow during an outage keeps only the newest events',async () => {
  const {fetch,bySignal} = recorder(Array(100).fill(503))
  const t = telemetry({endpoint:ENDPOINT,fetch,maxQueue:2,batchSize:2,retries:0,...quick})
  t.record({pipeline:'delivery',stage:'scan',agent:'orca'})
  await t.flush()
  t.record({pipeline:'delivery',stage:'claim',agent:'orca'})
  t.record({pipeline:'delivery',stage:'merge',agent:'orca'})
  const r = await t.flush()
  assert.equal(r.ok,false)
  assert.equal(r.pending,2)
  assert.equal(r.dropped,3,'one event dropped from each of three signal queues')
  const last = bySignal('traces').at(-1).body.resourceSpans[0].scopeSpans[0].spans
  assert.deepEqual(last.map(s => s.name),['factory.claim','factory.merge'])
})

test('retries retryable failures up to the limit then recovers on a later flush',async () => {
  const {calls,fetch,bySignal} = recorder([503,503,503, new Error('ECONNREFUSED'),new Error('x'),new Error('y')])
  const t = telemetry({endpoint:ENDPOINT,fetch,retries:1,...quick})
  t.record({pipeline:'development',stage:'review',agent:'dsh',ok:true,traceId,spanId})
  const first = await t.flush()
  assert.equal(first.ok,false)
  assert.equal(first.pending,1,'events kept for the next flush')
  assert.equal(calls.length,6,'three signals x (1 try + 1 retry)')
  const second = await t.flush()
  assert.deepEqual(second,{ok:true,pending:0,dropped:0})
  const spans = bySignal('traces').at(-1).body.resourceSpans[0].scopeSpans[0].spans
  assert.equal(spans[0].traceId,traceId)
})

test('non-retryable status is not retried and does not block later batches',async () => {
  const {calls,fetch,bySignal} = recorder([400,400,400])
  const t = telemetry({endpoint:ENDPOINT,fetch,retries:3,...quick})
  t.record({pipeline:'development',stage:'gate',agent:'codex',ok:true})
  const r = await t.flush()
  assert.equal(r.ok,false)
  assert.equal(r.pending,0)
  assert.equal(r.dropped,3,'one event dropped from each signal queue')
  assert.equal(calls.length,3)
  t.record({pipeline:'development',stage:'gate',agent:'codex',ok:true})
  const next = await t.flush()
  assert.deepEqual(next,{ok:true,pending:0,dropped:3})
  assert.equal(calls.length,6)
  assert.equal(bySignal('traces').length,2)
  assert.deepEqual(bySignal('traces').at(-1).body.resourceSpans[0].scopeSpans[0].spans
    .map(s => attrs(s.attributes)['factory.stage']),['gate'])
})

test('a hanging collector times out quickly and never blocks record',async () => {
  const {fetch} = recorder(Array(10).fill('hang'))
  const t = telemetry({endpoint:ENDPOINT,fetch,retries:0,timeoutMs:50,backoffMs:0})
  const started = Date.now()
  t.record({pipeline:'delivery',stage:'heartbeat',agent:'orca',ok:true})
  assert.ok(Date.now() - started < 20,'record returns immediately')
  const r = await t.flush()
  assert.equal(r.ok,false)
  assert.ok(Date.now() - started < 1000,`flush bounded, took ${Date.now() - started}ms`)
})

test('concurrent flush calls are serialized and do not duplicate sends',async () => {
  const {calls,fetch} = recorder()
  const t = telemetry({endpoint:ENDPOINT,fetch,...quick})
  t.record({pipeline:'planning',stage:'decision',agent:'dsh',ok:true})
  const [a,b] = await Promise.all([t.flush(),t.flush()])
  assert.equal(a.ok && b.ok,true)
  assert.equal(calls.length,3)
})

test('background flush starts when a batch fills',async () => {
  const {calls,fetch} = recorder()
  const t = telemetry({endpoint:ENDPOINT,fetch,batchSize:2,...quick})
  t.record({pipeline:'planning',stage:'knowledge',agent:'dsh',ok:true})
  assert.equal(calls.length,0)
  t.record({pipeline:'planning',stage:'tool',agent:'dsh',ok:true})
  await t.flush()
  assert.equal(calls.length,3)
})
