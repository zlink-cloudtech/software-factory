import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { adapters } from './targets.mjs'

const fingerprint = /^ap1-[a-f0-9]{32}$/
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const catalog = '.agents/plugins/marketplace.json'

// Installation deliberately preserves an existing user marketplace. Activation
// must not select an identically named plugin from such an unmanaged catalog.
function verify(root, target, teamName) {
  const runtime = '.factory/tools/' + target + '/'
  function read(relative) {
    let path = root
    const parts = relative.split('/')
    for (const [i, name] of parts.entries()) {
      if (!name || name === '.' || name === '..' || name.includes('\\')) throw Error()
      path = join(path, name)
      const s = lstatSync(path)
      if (i < parts.length - 1 ? !s.isDirectory() : !s.isFile() || s.nlink !== 1) throw Error()
    }
    return readFileSync(path)
  }
  try {
    const record = JSON.parse(read('.factory/installs/' + target + '.json'))
    if (record.target !== target || record.version !== 1 || record.teamName !== teamName) throw Error()
    const owned = path => {
      const bytes = read(path)
      if (record.hashes[path] !== digest(bytes)) throw Error()
      return bytes
    }
    if (target === 'codex') {
      let expected
      adapters.codex.project({ bundle: new Map(), teamName, runtime, plan(path, text) {
        if (path === catalog) expected = text
      } })
      if (owned(catalog).toString() !== expected) throw Error()
    }
    const manifest = JSON.parse(owned(runtime + 'manifest.json'))
    if (manifest.generator !== 'software-factory' || manifest.format !== 1 ||
        manifest.target !== target || manifest.team !== teamName) throw Error()
    const files = new Map(manifest.files.map(f => [f.path, f.sha256]))
    // Extra files such as untracked hooks could change what a native CLI loads.
    function verifyDirectory(prefix) {
      for (const entry of readdirSync(join(root, runtime, prefix), { withFileTypes: true })) {
        const path = prefix + entry.name
        if (path === 'manifest.json') continue
        if (entry.isDirectory()) verifyDirectory(path + '/')
        else {
          if (!entry.isFile() || !files.has(path) || digest(owned(runtime + path)) !== files.get(path)) throw Error()
          files.delete(path)
        }
      }
    }
    verifyDirectory('')
    if (files.size) throw Error()
    const id = 'factory-' + teamName
    if (target === 'codex') {
      const descriptor = JSON.parse(owned(runtime + '.codex-plugin/plugin.json'))
      if (descriptor.name !== id || descriptor.skills !== './skills/' ||
          JSON.parse(owned(runtime + 'plugin.json')).name !== id) throw Error()
      return id + '@software-factory'
    }
    const plugin = JSON.parse(owned(runtime + 'orca-plugin.json'))
    if (plugin.id !== id || plugin.publisher !== 'software-factory') throw Error()
    return plugin.publisher + '.' + id
  } catch {
    throw Error(target + ' 插件或 marketplace 无法确认由本项目工厂完整托管，拒绝激活')
  }
}

function invoke(root, file, args) {
  return spawnSync(file, args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 4 * 1024 * 1024
  })
}

export function activate({ root, target, teamName = 'standard', approve, dryRun = false }) {
  if (!['codex', 'orca'].includes(target) || typeof teamName !== 'string' ||
      !/^[a-z][a-z0-9-]{0,62}$/.test(teamName)) throw Error('无法识别激活目标或团队')
  if (approve !== undefined && (target !== 'orca' || typeof approve !== 'string' || !fingerprint.test(approve))) {
    throw Error('--approve 仅接受 Orca 返回的 ap1 指纹')
  }
  if (dryRun) return {
    target, dryRun: true, commands: target === 'codex'
      ? ['codex plugin marketplace add .', 'codex plugin add factory-' + teamName + '@software-factory']
      : ['orca plugin install .factory/tools/orca --json' + (approve ? ' --approve ' + approve : '')]
  }
  root = realpathSync(root)
  const plugin = verify(root, target, teamName)
  if (target === 'codex') {
    const added = invoke(root, 'codex', ['plugin', 'marketplace', 'add', root])
    if (added.status !== 0) throw Error('Codex 市场注册失败，请核对本机命令及同名市场来源')
    const location = /^Installed marketplace root: (.+)$/m.exec(added.stdout)?.[1]
    if (location && location !== root) throw Error('Codex 市场来源与目标项目不一致，拒绝激活')
    if (invoke(root, 'codex', ['plugin', 'add', plugin]).status !== 0) {
      throw Error('Codex 市场已注册，插件激活未确认，请核对后重试')
    }
  } else {
    const directory = join(root, '.factory/tools/orca')
    const args = ['plugin', 'install', directory, '--json']
    if (approve) args.push('--approve', approve)
    const response = invoke(root, 'orca', args)
    let reply
    for (const output of [response.stdout, response.stderr]) {
      if (!output) continue
      try { reply = JSON.parse(output); break } catch { /* Suppress CLI diagnostics. */ }
    }
    const data = reply?.error?.data
    const token = data?.approvalFingerprint
    if (reply?.ok === false && reply.error?.code === 'approval_required' &&
        data?.action === 'install' && data.pluginKey === plugin && data.source?.path === directory &&
        typeof token === 'string' && fingerprint.test(token)) {
      throw Error('Orca 需要批准本地面板插件，请核对发布者、文件和权限后再执行 factory install orca --activate --team ' +
        teamName + ' --approve ' + token)
    }
    if (response.status !== 0 || reply?.ok !== true || reply.result?.pluginKey !== plugin) {
      throw Error('Orca 插件激活未确认，请核对本机 Orca 和插件身份后重试')
    }
  }
  return { target, plugin, activated: true }
}
