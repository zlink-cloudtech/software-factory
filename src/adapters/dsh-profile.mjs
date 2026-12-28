import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const dshHome = () => resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))

// Use DSH itself to compose the candidate before mutating a linked bundle.
// DSH rewrites its generated root even for --dump-config. Project just the
// ordered package names and symlink the read-only inputs into a private home.
function projectProfile(home, profile, directory, name) {
  const current = join(dshHome(), 'profiles', profile)
  const target = join(home, 'profiles', profile)
  const path = join(current, 'package.json')
  const bundles = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).dsh?.profile?.bundles ?? [] : []
  if (!Array.isArray(bundles)) throw Error()
  if (!bundles.includes(name)) bundles.push(name)
  mkdirSync(join(target, 'node_modules'), { recursive:true })
  writeFileSync(join(target, 'package.json'), JSON.stringify({ dsh:{ profile:{ bundles } } }))
  symlinkSync(directory, join(target, 'node_modules', name), 'dir')
  // Resolve other bundles through the parent, after the candidate package.
  if (existsSync(join(current, 'node_modules'))) symlinkSync(join(current, 'node_modules'), join(home, 'node_modules'), 'dir')
  for (const [from, to] of [[current, target], [dshHome(), home]]) {
    const patch = join(from, 'cordis.patch.yml')
    if (existsSync(patch)) symlinkSync(patch, join(to, 'cordis.patch.yml'))
  }
}

// DSH's normalized dump groups top-level entries by "# == <bundle>".
// Only inspect those rows and config.id. Never evaluate YAML, !!js, nested
// tool declarations or prompts. Unknown shapes cannot confirm registration.
function verifyRows(text, patch, name) {
  const wanted = new Set([...patch.matchAll(/^    - id: preset-(software-factory\.[a-z0-9.-]+)$/gm)].map(match => match[1]))
  if (!wanted.size) throw Error()
  const labels = new Map()
  for (const [,id,label] of patch.matchAll(/^      config: \{"id":"([^"]+)","name":"([^"]+)"/gm)) labels.set(label,id)
  if (labels.size!==wanted.size) throw Error()
  const found = new Set()
  let source, provider=false
  for (const part of text.split(/^(?=# == |- )/m)) {
    if (part.startsWith('# == ')) {
      source = part.split('\n', 1)[0].slice(5)
      continue
    }
    if (!part.startsWith('- ')) continue
    const row = '  ' + part.slice(2)
    const entry = /^  id: (\S+)$/m.exec(row)?.[1]
    const preset = /^  name: ['"]?@deepseek-ai\/dsh-agent-preset['"]?$/m.test(row)
    const id = /^    id: (\S+)$/m.exec(row)?.[1]
    const label = /^    name: (.+)$/m.exec(row)?.[1]?.replace(/^['"]|['"]$/g,'')
    if (preset && labels.has(label) && labels.get(label)!==id) throw Error()
    if (entry===name.slice(0,-4)+'-skills') {
      if (provider || source!==name || /^  disabled: (?!false$)/m.test(row) ||
          !/^  name: ['"]?@deepseek-ai\/dsh-skill-filesystem['"]?$/m.test(row)) throw Error()
      provider=true
    }
    if (!(entry?.startsWith('preset-') && wanted.has(entry.slice(7))) && !(preset && wanted.has(id))) continue
    if (!preset || label && labels.get(label)!==id || source !== name || entry !== 'preset-' + id || !wanted.has(id) || found.has(id) ||
        /^  disabled: (?!false$)/m.test(row)) throw Error()
    found.add(id)
  }
  if (!provider || found.size !== wanted.size) throw Error()
}

export function verifyDshProfile(directory, profile, name, { proposed = false } = {}) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(profile) || !/^software-factory-[a-z][a-z0-9-]*-dsh$/.test(name)) throw Error('无效的 DSH profile 或插件名')
  const home = proposed ? mkdtempSync(join(tmpdir(), 'factory-dsh-')) : dshHome()
  try {
    if (proposed) projectProfile(home, profile, directory, name)
    const text = execFileSync('dsh', ['--profile', profile, '--dump-config'], {
      cwd:tmpdir(), env:{ ...process.env, DSH_HOME:home }, encoding:'utf8', timeout:15000,
      stdio:['ignore','pipe','ignore'], maxBuffer:8 * 1024 * 1024
    })
    verifyRows(text, readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), name)
  } catch {
    throw Error('无法确认 DSH 预设 '+name+'（'+profile+'）。请核对 dsh --dump-config、同名或同 ID 冲突，移除禁用或改写工厂预设的补丁后重试')
  } finally {
    if (proposed) rmSync(home, { recursive:true, force:true })
  }
}

const stat = path => lstatSync(path,{throwIfNoEntry:false})

// A native registration is a three-way binding. A partial registration or a
// package linked to another checkout is never authorization to take it over.
export function registration(directory,profile,name) {
  const target=join(dshHome(),'profiles',profile)
  const link=join(target,'node_modules',name)
  const file=join(target,'package.json')
  try {
    if ([join(dshHome(),'profiles'),target,join(target,'node_modules')].some(dir=>stat(dir) && !stat(dir).isDirectory())) throw Error()
    if (stat(file) && (!stat(file).isFile() || stat(file).nlink!==1)) throw Error()
    const pkg=stat(file) ? JSON.parse(readFileSync(file,'utf8')) : {}
    const bundles=pkg.dsh?.profile?.bundles ?? []
    if (['optionalDependencies','devDependencies','peerDependencies'].some(k=>Object.hasOwn(pkg[k]??{},name))) throw Error()
    const dep=pkg.dependencies?.[name]
    const count=bundles.filter(b=>b===name).length
    if (!count && !stat(link) && dep===undefined) return false
    if (count!==1 || !stat(link)?.isSymbolicLink() || !stat(directory)?.isDirectory() ||
        realpathSync(link)!==realpathSync(directory) || typeof dep!=='string' || !dep.startsWith('link:') ||
        realpathSync(resolve(target,dep.slice(5)))!==realpathSync(directory)) throw Error()
    return true
  } catch {
    throw Error('DSH '+profile+' 中 '+name+' 的登记或链接归属不明。请核对 package.json 及链接，恢复原登记或使用独立 profile 后重试。')
  }
}

export function checkDshLinks(installed,candidate,name,{profile,changing=true}={}) {
  const profiles=join(dshHome(),'profiles')
  if (stat(profiles) && !stat(profiles).isDirectory()) throw Error('DSH profiles 目录异常，请先核对本机 DSH_HOME')
  if (profile) {
    registration(installed,profile,name)
    verifyDshProfile(candidate,profile,name,{proposed:true})
  }
  if (!existsSync(profiles) || !existsSync(installed)) return
  for (const other of readdirSync(profiles)) {
    if (profile===other || !/^[a-z0-9][a-z0-9_-]*$/i.test(other)) continue
    const link=join(profiles,other,'node_modules',name)
    const file=join(profiles,other,'package.json')
    const ownsLink=existsSync(link) && realpathSync(link)===realpathSync(installed)
    // Also catch a missing/replaced symlink whose dependency still names us.
    if (!ownsLink) {
      if (!stat(file)?.isFile()) continue
      let dep
      try { dep=JSON.parse(readFileSync(file,'utf8')).dependencies?.[name] }
      catch { throw Error('DSH '+other+' 的 package.json 无效，请修复后重试') }
      if (typeof dep!=='string' || !dep.startsWith('link:')) continue
      const dest=resolve(profiles,other,dep.slice(5))
      if (!existsSync(dest) || realpathSync(dest)!==realpathSync(installed)) continue
    }
    registration(installed,other,name)
    if (!changing) continue
    if (profile) throw Error('DSH 插件已被 '+other+' 共享。请先运行 factory update agents dsh 核对全部关联 profile，再安装。')
    verifyDshProfile(candidate,other,name,{proposed:true})
  }
}
