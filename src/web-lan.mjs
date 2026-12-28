// Explicit LAN access for the read-only board.
// Everything is validated before a listener is created. Any failure rejects the
// request with a readable reason; there is no downgrade to plaintext or all
// interfaces. The password stays in memory and never appears in errors or logs.
import { constants as fsConstants, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, unlinkSync } from 'node:fs'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isPrivateIPv4, ipv4Octets } from './web-guard.mjs'

export class LanConfigError extends Error {
  constructor(reason, recovery) {
    super(reason + (recovery ? '。' + recovery : ''))
    this.name = 'LanConfigError'
    this.reason = reason
    this.recovery = recovery
  }
}

const reject = (reason, recovery) => { throw new LanConfigError(reason, recovery) }
const MAX_PEM = 1024 * 1024
const MAX_PASSWORD_FILE = 1024

export function defaultLanDeps() {
  return { interfaces: () => networkInterfaces(), now: () => new Date(), uid: () => process.getuid?.() }
}

function requirePath(value, label) {
  if (typeof value !== 'string' || !value.trim()) reject('缺少' + label + '路径', '请提供' + label + '的绝对路径')
  if (!isAbsolute(value) || value.includes('\0')) reject(label + '路径不合法', '请使用绝对路径')
  return resolve(value)
}

// A private file must be a regular, single-link file owned by the operator and
// inaccessible to group and other users. Links are refused so a swapped path
// cannot leak the password or point at another user's file.
function privateFile(file, label, uid) {
  let info
  try { info = lstatSync(file) } catch { reject(label + '文件不存在', '请核对' + label + '路径后重试') }
  if (info.isSymbolicLink() || !info.isFile()) reject(label + '必须是普通文件', '请改用普通文件，不要使用链接或目录')
  if (info.nlink !== 1) reject(label + '存在硬链接', '请只保留一个指向该文件的路径')
  if (info.uid !== uid) reject(label + '不属于当前用户', '请改为当前用户拥有的文件')
  if ((info.mode & 0o077) !== 0) reject(label + '权限过宽，组和其他用户不得访问', '请执行 chmod 600 收紧权限后重试')
  return info
}

// Bounded read through a no-follow descriptor; returns { data, info }.
function readRegular(file, label, uid, limit) {
  let info
  try { info = lstatSync(file) } catch { reject(label + '文件不存在', '请核对' + label + '路径后重试') }
  if (info.isSymbolicLink() || !info.isFile()) reject(label + '必须是普通文件', '请改用普通文件，不要使用链接或目录')
  if (info.nlink !== 1) reject(label + '存在硬链接', '请只保留一个指向该文件的路径')
  if (info.uid !== uid) reject(label + '不属于当前用户', '请改为当前用户拥有的文件')
  return boundedRead(file, label, info, limit)
}

// Private files also refuse any group or other access.
function readPrivate(file, label, uid, limit) {
  const info = privateFile(file, label, uid)
  return boundedRead(file, label, info, limit)
}

function boundedRead(file, label, info, limit) {
  if (info.size > limit) reject(label + '文件过大', '请核对' + label + '文件内容')
  let fd
  try { fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)) } catch {
    reject(label + '无法读取', '请核对' + label + '路径和权限后重试')
  }
  try {
    const buffer = Buffer.alloc(limit + 1)
    let total = 0
    for (;;) {
      const read = readSync(fd, buffer, total, limit + 1 - total, total)
      if (read <= 0) break
      total += read
      if (total > limit) reject(label + '文件过大', '请核对' + label + '文件内容')
    }
    return { data: buffer.subarray(0, total), info }
  } finally { closeSync(fd) }
}

export function networkAddresses(interfaces) {
  const list = []
  for (const entries of Object.values(interfaces ?? {})) {
    for (const entry of entries ?? []) {
      if (entry && (entry.family === 'IPv4' || entry.family === 4)) list.push(entry.address)
    }
  }
  return list
}

// A single trailing newline is tolerated; anything else must be printable,
// non-whitespace ASCII between 32 and 256 characters long.
export function normalizePassword(data) {
  let buffer = Buffer.from(data)
  if (buffer.length > 0 && buffer[buffer.length - 1] === 0x0a) buffer = buffer.subarray(0, -1)
  if (buffer.length > 0 && buffer[buffer.length - 1] === 0x0d) buffer = buffer.subarray(0, -1)
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] < 0x21 || buffer[i] > 0x7e) return null
  }
  return buffer
}

function checkPassword(data) {
  const buffer = normalizePassword(data)
  if (buffer === null) reject('口令包含空白或非 ASCII 字符', '请使用 32 到 256 个非空白 ASCII 字符的口令')
  if (buffer.length < 32 || buffer.length > 256) reject('口令长度必须为 32 到 256 个字符', '请重新生成口令文件后重试')
  return buffer
}

// X509Certificate.validFrom / validTo are already Date objects in Node 24;
// older runtimes return OpenSSL strings that need parsing.
function certTime(value) {
  return value instanceof Date ? value.getTime() : Date.parse(value)
}

function certificateTimes(certificate) {
  return { validFrom: certTime(certificate.validFrom), validTo: certTime(certificate.validTo) }
}

function checkCertificate(certificate, address, now) {
  const { validFrom, validTo } = certificateTimes(certificate)
  const at = now.getTime()
  if (!Number.isFinite(validFrom) || !Number.isFinite(validTo)) reject('证书有效期无法解析', '请重新签发证书')
  if (at < validFrom) reject('证书尚未生效', '请等待证书生效时间或重新签发后重试')
  if (at >= validTo) reject('证书已过期', '请续签证书并停止后再启动服务')
  let covered = false
  try { covered = certificate.checkIP(address) } catch { covered = false }
  if (!covered) reject('证书 SAN 未包含所选地址', '请重新签发 SAN 包含所选私网 IPv4 地址的证书')
}

// Validate the LAN configuration without creating any listener.
// Returns in-memory material plus the certificate lifetime for status checks.
export function validateLanConfig(options, deps = {}) {
  const {
    interfaces = () => networkInterfaces(), now = () => new Date(), uid = () => process.getuid?.()
  } = deps
  const currentUid = uid()
  if (!Number.isInteger(currentUid)) reject('无法确认当前用户', '请在 macOS 用户会话中运行')
  if (!options || typeof options !== 'object') reject('缺少局域网配置', '请提供 --lan-address、--lan-cert、--lan-key、--lan-password')
  const address = typeof options.address === 'string' ? options.address.trim() : ''
  if (!ipv4Octets(address)) reject('所选地址不是 IPv4 地址', '请提供本机网卡上的 RFC 1918 私网 IPv4 地址')
  if (!isPrivateIPv4(address)) reject('所选地址不是 RFC 1918 私网 IPv4 地址', '请选择本机的一张私网网卡地址')
  if (!networkAddresses(interfaces()).includes(address)) reject('所选地址不在本机网卡上', '请核对当前网卡地址后重试')
  const certificatePath = requirePath(options.cert, '证书')
  const keyPath = requirePath(options.key, '私钥')
  const passwordPath = requirePath(options.passwordFile, '口令')
  const passwordData = readPrivate(passwordPath, '口令', currentUid, MAX_PASSWORD_FILE)
  const password = checkPassword(passwordData.data)
  const certificateData = readRegular(certificatePath, '证书', currentUid, MAX_PEM)
  // A public certificate may be world-readable but must not be writable by others.
  if (certificateData.info.mode & 0o022) reject('证书可被其他用户写入', '请收紧证书权限（组和其他用户不可写）后重试')
  const keyData = readPrivate(keyPath, '私钥', currentUid, MAX_PEM)
  let certificate, privateKey
  try { certificate = new X509Certificate(certificateData.data) } catch { reject('证书无法解析', '请提供 PEM 格式的证书文件') }
  try { createPrivateKey(keyData.data) } catch { reject('私钥无法解析', '请提供未加密的 PEM 格式私钥文件') }
  let paired = false
  try { paired = certificate.checkPrivateKey(createPrivateKey(keyData.data)) } catch { paired = false }
  if (!paired) reject('私钥与证书不匹配', '请确认私钥和证书来自同一密钥对')
  checkCertificate(certificate, address, now())
  const { validFrom, validTo } = certificateTimes(certificate)
  return {
    address,
    certificatePath,
    keyPath,
    passwordPath,
    // Latin-1 round-trips the ASCII bytes exactly without any decoding loss.
    password: password.toString('latin1'),
    certificate: certificateData.data,
    privateKey: keyData.data,
    validFrom,
    validTo
  }
}

// Read the registered certificate file for status reporting. The running TLS
// server never calls this; it keeps the material read at startup.
export function describeCertificate(file, now, address) {
  if (typeof file !== 'string' || !file) return { readable: false, valid: false, reason: '未记录证书文件' }
  let data
  try { data = readFileSync(file) } catch { return { readable: false, valid: false, reason: '证书文件不存在或无法读取' } }
  let certificate
  try { certificate = new X509Certificate(data) } catch { return { readable: false, valid: false, reason: '证书文件无法解析' } }
  const { validFrom, validTo } = certificateTimes(certificate)
  const at = now.getTime()
  if (!Number.isFinite(validFrom) || !Number.isFinite(validTo)) return { readable: true, valid: false, reason: '证书有效期无法解析' }
  if (at < validFrom) return { readable: true, valid: false, reason: '证书尚未生效', validFrom, validTo }
  if (at >= validTo) return { readable: true, valid: false, reason: '证书已过期', validFrom, validTo }
  if (address) {
    let covered = false
    try { covered = certificate.checkIP(address) } catch { covered = false }
    if (!covered) return { readable: true, valid: false, reason: '证书 SAN 未包含所选地址', validFrom, validTo }
  }
  return { readable: true, valid: true, validFrom, validTo }
}

export function addressOnHost(address, interfaces) {
  return networkAddresses(interfaces).includes(address)
}

// Runtime health for a running LAN board: a certificate that expired after
// startup or an address that left the host makes the service unavailable.
export function lanHealth(config, deps = {}) {
  const interfaces = typeof deps.interfaces === 'function' ? deps.interfaces : () => networkInterfaces()
  const now = typeof deps.now === 'function' ? deps.now : () => new Date()
  const address = config?.address
  if (typeof address !== 'string' || !isPrivateIPv4(address)) return { ok: false, reason: '局域网地址配置无效' }
  const certificate = describeCertificate(config.certFile ?? config.certificatePath, now(), address)
  if (!certificate.valid) return { ok: false, reason: certificate.reason }
  if (!addressOnHost(address, interfaces())) return { ok: false, reason: '所选网卡地址已不在本机' }
  return { ok: true }
}

// Single-project LAN lock shared by foreground and background boards. It lives
// under the factory state directory so two projects cannot both expose a LAN
// board. The record holds no secrets.
const lockPath = home => join(home, 'web-lan.lock')

function readLock(path) {
  try {
    const info = lstatSync(path)
    if (!info.isFile()) return null
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (!value || typeof value !== 'object' || !Number.isInteger(value.pid)) return null
    return value
  } catch { return null }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

export function acquireLanLock(home, { root, label = 'web', pid = process.pid, isAlive = alive } = {}) {
  const path = lockPath(home)
  if (!root) reject('缺少项目根目录', '请从项目根目录运行')
  if (typeof home !== 'string' || !home) reject('缺少状态目录', '请检查 FACTORY_HOME 或状态目录权限')
  try { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }) } catch {
    reject('状态目录不可用', '请检查 ' + dirname(path) + ' 的权限')
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600)
      try { writeFileSync(fd, JSON.stringify({ root, pid, label, at: new Date().toISOString() }) + '\n') }
      finally { closeSync(fd) }
      return { path, root, label, pid }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const current = readLock(path)
      if (current && current.root === root) return { path, root, label, pid, reentrant: true }
      if (current && isAlive(current.pid)) {
        reject('另一个项目已开启局域网看板：' + current.root,
          '请先在占用项目停止局域网看板（factory service stop web 或关闭前台看板）后再重试')
      }
      // Stale record from an exited process: take it over atomically.
      try { unlinkSync(path) } catch { /* another process may have removed it */ }
    }
  }
  reject('无法获取局域网占用记录', '请检查状态目录权限后重试')
}

export function releaseLanLock(lock) {
  if (!lock?.path) return
  try {
    const current = readLock(lock.path)
    if (!current || current.pid !== lock.pid || current.root !== lock.root) return
    unlinkSync(lock.path)
  } catch { /* already released */ }
}

export function readLanLock(home) {
  return readLock(lockPath(home))
}
