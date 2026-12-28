// Shared request guards for the read-only board server.
// Default mode keeps the original loopback-only, unauthenticated rules.
// LAN mode adds a peer-address check and one fixed read-only account.
import { createHash, timingSafeEqual } from 'node:crypto'

export const LAN_USER = 'factory'

export function ipv4Octets(value) {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value.trim())
  if (!match) return null
  const octets = match.slice(1).map(Number)
  return octets.every(n => n >= 0 && n <= 255) ? octets : null
}

// RFC 1918 private IPv4 ranges only.
export function isPrivateIPv4(value) {
  const octets = ipv4Octets(value)
  if (!octets) return false
  const [a, b] = octets
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

// Normalizes IPv4-mapped IPv6 forms such as ::ffff:192.168.1.5.
export function peerAddress(value) {
  if (typeof value !== 'string') return ''
  const lower = value.toLowerCase()
  return lower.startsWith('::ffff:') ? lower.slice(7) : lower
}

// Only the socket peer counts. Proxy headers never make a source trusted.
export function lanSourceAllowed(socket) {
  try { return isPrivateIPv4(peerAddress(socket?.remoteAddress)) } catch { return false }
}

// Validate Host and Origin against the socket's own listen address and port.
// Cross-site fetches are refused unless they are top-level documents.
export function hostAllowed(req, mode) {
  const { host, origin } = req.headers ?? {}
  const socket = req.socket ?? {}
  const suffix = socket.localPort === 80 ? '' : ':' + socket.localPort
  // LAN mode accepts exactly the selected listen address; loopback keeps the
  // original pair of names.
  const names = mode === 'lan'
    ? [socket.localAddress + suffix]
    : ['127.0.0.1' + suffix, 'localhost' + suffix]
  if (typeof host !== 'string' || !names.includes(host)) return false
  if (origin && origin !== (mode === 'lan' ? 'https://' : 'http://') + host) return false
  if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-dest'] !== 'document') return false
  return true
}

// Digest before comparison keeps the constant-time step independent of input length.
function digest(value) {
  return createHash('sha256').update(value).digest()
}

export function basicCredentials(header) {
  if (typeof header !== 'string') return null
  const match = /^Basic\s+([A-Za-z0-9+/]+=*)\s*$/i.exec(header)
  if (!match) return null
  let decoded
  try { decoded = Buffer.from(match[1], 'base64').toString('utf8') } catch { return null }
  const separator = decoded.indexOf(':')
  if (separator < 0) return null
  return { user: decoded.slice(0, separator), password: decoded.slice(separator + 1) }
}

export function basicAllowed(header, password, user = LAN_USER) {
  if (typeof password !== 'string' || !password) return false
  const credentials = basicCredentials(header)
  const userMatch = timingSafeEqual(digest(credentials?.user ?? ''), digest(user))
  const passwordMatch = timingSafeEqual(digest(credentials?.password ?? ''), digest(password))
  return !!credentials && userMatch && passwordMatch
}

export function basicChallenge() {
  return 'Basic realm="factory", charset="UTF-8"'
}

// The only method a read-only board accepts.
export function methodAllowed(method) {
  return method === 'GET'
}
