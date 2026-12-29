import { createServer } from 'node:http'
import { once } from 'node:events'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { factoryService } from './factory-service.mjs'
import { prometheus } from './prometheus.mjs'

// Only these packaged assets can be served. Keep them in memory so a global
// server continues working if its temporary checkout goes away.
function loadPages() {
  const assets = new Map()
  function read(name) {
    const file = fileURLToPath(new URL(name, import.meta.url))
    if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw Error('Board page unavailable')
    return readFileSync(file, 'utf8')
  }
  const shell = read('./web.html')
  for (const route of ['/tickets', '/project', '/insights']) assets.set(route, { body: shell, type: 'text/html' })
  const home = shell.replace('<!-- factory -->', () => read('./web/factory.svg'))
  assets.set('/', { body: home, type: 'text/html' })
  assets.set('/monitor', { body: read('./web/monitor.html'), type: 'text/html' })
  for (const file of ['ui.mjs', 'model.mjs', 'console.mjs', 'tickets.mjs', 'monitor.mjs',
    'ui.css', 'console.css', 'monitor.css']) {
    const type = file.endsWith('.css') ? 'text/css' : 'text/javascript'
    assets.set('/web/' + file, { body: read('./web/' + file), type })
  }
  return assets
}

// Optional, operator-supplied destination. No proxying, client-provided URLs,
// credentials, query parameters or local project identifiers are forwarded.
function dashboardUrl(raw) {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.search || url.hash) return null
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url
  } catch {}
  return null
}

function query(service, route, params) {
  const valid = (...keys) => [...params.keys()].every(key =>
    (key === 'project' || keys.includes(key)) && params.getAll(key).length === 1)
  const project = params.get('project') || ''
  switch (route) {
    case '/api/console':
      return valid() && service.console(project)
    case '/api/ticket':
      return valid('id') && params.get('id') && service.ticket(project, params.get('id'))
    case '/api/monitor': {
      const hours = params.get('hours') ?? '48'
      return valid('hours') && ['24', '48', '168', '720'].includes(hours) && service.monitor(project, Number(hours))
    }
    case '/api/dispatches': {
      const page = params.get('page') ?? '1'
      return valid('page') && /^[1-9]\d{0,7}$/.test(page) && service.dispatches(project, Number(page))
    }
    case '/api/board':
      return params.getAll('project').length <= 1 && service.board(project)
  }
}

export async function serve(root, config, { port = 4317, all = false } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid board port')
  const service = factoryService({ root: all ? undefined : realpathSync(root), all, config })
  const pages = loadPages()
  const dashboard = dashboardUrl(process.env.FACTORY_DASHBOARD_URL)
  const probe = prometheus(process.env.FACTORY_PROMETHEUS_URL)
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const send = (code, body, type = 'text/plain') => {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    const { host, origin } = req.headers
    const suffix = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort
    if (!['127.0.0.1' + suffix, 'localhost' + suffix].includes(host) ||
        (origin && origin !== 'http://' + host) ||
        (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-dest'] !== 'document')) {
      return send(403, 'Forbidden')
    }
    if (req.method !== 'GET') return send(405, 'GET only')
    const route = req.url.split('?')[0]
    try {
      if (route === '/monitor' && dashboard &&
          !['http://127.0.0.1' + suffix, 'http://localhost' + suffix].includes(dashboard.origin)) {
        res.setHeader('Location', dashboard.href)
        return send(302, 'Found')
      }
      const page = pages.get(route)
      if (page) return send(200, page.body, page.type)
      if (route === '/api/telemetry') {
        if (!probe || req.url !== route) return send(404, 'Not found')
        return void probe.read().then(result => result.status === 'ok'
          ? send(200, JSON.stringify({ samples: result.samples }), 'application/json')
          : send(503, 'Telemetry unavailable'), () => send(503, 'Telemetry unavailable'))
      }
      const data = query(service, route, new URLSearchParams(req.url.slice(route.length)))
      if (data && route === '/api/monitor') data.telemetryEnabled = !!probe
      return data ? send(200, JSON.stringify(data), 'application/json') : send(404, 'Not found')
    } catch { return send(503, 'Board unavailable') }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}
