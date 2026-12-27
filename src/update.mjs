import { spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { TARGETS } from './adapters/targets.mjs'
import { build, targets } from './build.mjs'
import { checkBots, install } from './install.mjs'

const packageName = '@zlink-cloudtech/software-factory'
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const stable = version => typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)

function newer(candidate, current) {
  const parts = current.split('.').map(Number)
  return candidate.split('.').map((v, i) => Number(v) - parts[i]).find(Boolean) > 0
}

function installed(root, target) {
  if (target !== undefined && !TARGETS.includes(target)) throw Error('无效的更新目标')
  const dir = join(root, '.factory', 'installs')
  for (const path of [join(root, '.factory'), dir]) {
    const info = stat(path)
    if (info && !info.isDirectory()) throw Error('安装目录异常 ' + path)
  }
  const records = []
  for (const name of target ? [target] : TARGETS) {
    const path = join(dir, name + '.json')
    const info = stat(path)
    if (!info) continue
    if (!info.isFile() || info.nlink !== 1) throw Error('拒绝链接或异常安装记录 ' + path)
    let record
    try { record = JSON.parse(readFileSync(path, 'utf8')) } catch {}
    if (record?.target !== name || record.version !== 1 || typeof record.teamName !== 'string' ||
        !/^[a-z][a-z0-9-]{0,62}$/.test(record.teamName) ||
        !record.hashes || typeof record.hashes !== 'object' || Array.isArray(record.hashes)) {
      throw Error('安装记录无效 ' + path)
    }
    records.push(record)
  }
  if (!records.length) throw Error('未找到安装记录，请先运行 factory install ' + (target ?? '<平台>'))
  return records
}

// Never adopt a bot or identity during update. Verify the current binding,
// including any pinned IDs and managed file digests, before building a plan.
function binding(root, record) {
  if (record.target !== 'orca') return {}
  const { orcaTeam, orcaBots, orcaBotIds, hashes } = record
  if (orcaBots === undefined) {
    if (orcaBotIds !== undefined || Object.keys(hashes).some(key => key.startsWith('bot/'))) {
      throw Error('缺少完整的机器人绑定，请核实后重新安装')
    }
    return orcaTeam ? { orcaTeam } : { orcaBots: record.projectBots }
  }
  const botsDir = join(homedir(), '.orca', 'bots')
  const report = checkBots(root, botsDir)
  // A project-only upgrade may have shipped new skills the bots don't
  // have yet. install() checks all existing skills and refuses local edits.
  if (report.scope !== 'native' || report.bots.some(bot =>
    !['ok', 'drift'].includes(bot.status) || bot.identity === false ||
    !Object.hasOwn(hashes, 'bot/' + bot.name + '/SKILL.md'))) {
    throw Error('Orca 绑定或托管文件已变化，请核对 factory bots')
  }
  const takeover = report.bots.every(bot => bot.identity === true)
  if (!takeover && report.bots.some(bot => bot.identity !== null)) throw Error('Orca 身份托管状态不一致')
  return { botsDir, takeover, ...(orcaTeam ? { orcaTeam } : { orcaBots }) }
}

// Use a fresh prefix and an absolute entry point. Running npx from the
// project could select a local executable or apply project npm settings.
function latestCli(out, current) {
  const registry = 'https://registry.npmjs.org/'
  const npm = spawnSync('npm', [
    'install', '--prefix', out, '--ignore-scripts', '--no-audit', '--no-fund',
    '--no-save', '--no-package-lock', '--registry=' + registry, '--@zlink-cloudtech:registry=' + registry,
    packageName + '@latest'
  ], { cwd: out, stdio: 'ignore', timeout: 120000 })
  if (npm.status !== 0) throw Error('无法从 npmjs 获取 ' + packageName + '，请检查 npm 和网络')
  const dir = join(out, 'node_modules', packageName)
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  if (pkg.name !== packageName || !stable(pkg.version) || !stable(current)) throw Error('无法确认软件工厂版本')
  if (newer(pkg.version, current)) return join(dir, 'bin', 'factory.mjs')
}

export function update(root, source, { target, dryRun = false, latest = false } = {}) {
  const records = installed(root, target)
  const { version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  if (latest && dryRun) {
    return { dryRun, package: packageName + '@latest', targets: records.map(r => r.target), network: false }
  }
  const out = mkdtempSync(join(tmpdir(), 'factory-update-'))
  try {
    if (latest) {
      const cli = latestCli(out, version)
      if (cli) {
        const child = spawnSync(process.execPath, [cli, 'update', ...(target ? [target] : [])], { cwd: root, stdio: 'inherit' })
        if (child.status !== 0) throw Error('新版 CLI 更新未完成')
        return
      }
    }
    // Reuse the installer's ownership and conflict checks for every target
    // before writing any target. DSH link registrations follow the same path.
    const plans = records.map(record => {
      const { target, teamName } = record
      const options = { teamName, ...binding(root, record) }
      build(source, out, teamName, { targets: { [target]: targets[target] }, orcaTeam: options.orcaTeam })
      const apply = dryRun => install(root, join(out, target), target, { ...options, dryRun })
      const preview = apply(true)
      // Only read the existing manifest after install() verifies its path
      // and ownership. A global CLI may lag behind an earlier --latest.
      const manifest = join(root, '.factory', 'tools', target, 'manifest.json')
      if (stat(manifest)) {
        const prior = JSON.parse(readFileSync(manifest, 'utf8')).version
        if (stable(prior) && stable(version) && newer(prior, version)) {
          throw Error(target + ' 已安装 ' + prior + '，拒绝降级至 ' + version + '，请升级 CLI 或使用 --latest')
        }
      }
      return { apply, preview }
    })
    return { version, dryRun, results: plans.map(plan => dryRun ? plan.preview : plan.apply(false)) }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
