import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { activate as activatePlugin } from './adapters/activate.mjs'
import { checkDshLinks } from './adapters/dsh-profile.mjs'
import { dshPackageName } from './adapters/dsh.mjs'
import { assertCurrentBinding } from './adapters/roster.mjs'
import { TARGETS } from './adapters/targets.mjs'
import { build, targets } from './build.mjs'
import { orcaTeam as normalizeTeam } from './contract.mjs'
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
  assertCurrentBinding(record)
  const { orcaTeam, orcaBots, orcaBotIds, hashes } = record
  if (orcaBots === undefined) {
    if (orcaBotIds !== undefined || Object.keys(hashes).some(key => key.startsWith('bot/'))) {
      throw Error('缺少完整的机器人绑定，请核实后重新安装')
    }
    return orcaTeam ? { orcaTeam } : { orcaBots: record.projectBots }
  }
  // install() can restore an archived instance. A refresh must never do that.
  if (orcaTeam) {
    if (!orcaBotIds) {
      throw Error('当前 Orca 团队尚未固定机器人 ID。请核对 factory bots --native 名单后运行 factory install orca --bots --wait 固定 ID，再重试更新')
    }
    const current = normalizeTeam(orcaTeam)
    if (!Array.isArray(record.previousBindings ?? [])) throw Error('Orca 历史绑定无效')
    for (const item of record.previousBindings ?? []) {
      if (item?.orcaTeam === undefined) continue
      const prior = normalizeTeam(item.orcaTeam)
      if (prior.name === current.name && prior.prefix === current.prefix) {
        throw Error('Orca 当前绑定与历史绑定重复，请核对 factory bots')
      }
    }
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

// Selectors are assertions on the active native installation, never overrides.
function assertInstance(target, record, teamName, botPrefix) {
  if (teamName === undefined && botPrefix === undefined) return
  if (target !== 'orca') throw Error('--team-name 和 --bot-prefix 仅适用于显式指定的 orca')
  if (!record.orcaTeam || !record.orcaBots) {
    throw Error('当前项目尚未绑定 Orca 原生团队和机器人 ID，请核对 factory bots --native')
  }
  if (teamName !== undefined && (!teamName || teamName !== record.orcaTeam.name)) {
    throw Error('--team-name 与当前绑定的 Orca 团队不匹配')
  }
  if (botPrefix !== undefined && (!botPrefix || botPrefix !== record.orcaTeam.prefix)) {
    throw Error('--bot-prefix 与当前绑定的 Orca 机器人前缀不匹配')
  }
}

// Carry the project and receipt snapshot across a potentially slow npm fetch.
// Identical display names do not imply the same pinned IDs.
function snapshot(root, records, expected) {
  const digest = createHash('sha256').update(JSON.stringify([realpathSync(root), records])).digest('hex')
  if (expected !== undefined && expected !== digest) throw Error('更新期间项目安装记录已变化，请重新核对')
  return digest
}

function describe(record, result) {
  const { target, changed } = result
  const refresh = { packageDir: '.factory/tools/' + target, activationRequested: !!result.activation }
  if (target === 'orca') {
    refresh.bots = [...new Set(Object.values(record.orcaBots ?? {}))]
    refresh.botFilesChanged = changed.filter(path => path.startsWith('bot/')).length
  } else if (target === 'codex') {
    refresh.agentsDir = '.codex/agents'
    refresh.agentFilesChanged = changed.filter(path => path.startsWith('.codex/agents/')).length
  } else if (target === 'dsh') {
    refresh.skillFilesChanged = changed.filter(path => path.startsWith(refresh.packageDir + '/skills/')).length
    refresh.registration = '保留现有链接，不注册或重启 DSH'
  }
  return { ...result, refresh }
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

export function update(root, source, { target, dryRun = false, latest = false, teamName, botPrefix, activate = false } = {}) {
  if (typeof activate !== 'boolean' || (activate && target !== 'codex')) {
    throw Error('--activate 仅适用于显式指定的 codex')
  }
  const records = installed(root, target)
  const expected = snapshot(root, records, process.env.FACTORY_UPDATE_SNAPSHOT)
  assertInstance(target, records[0], teamName, botPrefix)
  const entries = records.map(record => ({ record, bound: binding(root, record), digest: snapshot(root, [record]) }))
  const { version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  if (latest && dryRun) {
    return { dryRun, package: packageName + '@latest', targets: records.map(r => r.target), network: false,
      ...(activate ? { activation: activatePlugin({ root, target, teamName: records[0].teamName, dryRun }) } : {}) }
  }
  const out = mkdtempSync(join(tmpdir(), 'factory-update-'))
  try {
    if (latest) {
      const cli = latestCli(out, version)
      snapshot(root, installed(root, target), expected)
      if (cli) {
        const args = [cli, 'update', ...(target ? [target] : [])]
        if (teamName !== undefined) args.push('--team-name=' + teamName)
        if (botPrefix !== undefined) args.push('--bot-prefix=' + botPrefix)
        if (activate) args.push('--activate')
        const child = spawnSync(process.execPath, args, {
          cwd: root, stdio: 'inherit', env: { ...process.env, FACTORY_UPDATE_SNAPSHOT: expected }
        })
        if (child.status !== 0) throw Error('新版 CLI 更新未完成')
        return
      }
    }
    // Reuse the installer's ownership and conflict checks for every target
    // before writing any target. DSH link registrations follow the same path.
    const plans = entries.map(({ record, bound, digest }) => {
      const { target, teamName } = record
      const options = { teamName, ...bound }
      build(source, out, teamName, { targets: { [target]: targets[target] }, orcaTeam: options.orcaTeam })
      const apply = dryRun => {
        snapshot(root, installed(root, target), digest)
        const result = install(root, join(out, target), target, { ...options, dryRun })
        if (activate) {
          try { result.activation = activatePlugin({ root, target, teamName, dryRun }) }
          catch (error) {
            if (dryRun) throw error
            throw Error('项目文件已更新，Codex 插件激活失败，可重试 factory update codex --activate。' + error.message)
          }
        }
        return describe(record, result)
      }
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
      if (target === 'dsh' && !dryRun) {
        checkDshLinks(join(root, '.factory', 'tools', target), join(out, target), dshPackageName(teamName))
      }
      return { apply, preview }
    })
    return { version, dryRun, results: plans.map(plan => dryRun ? plan.preview : plan.apply(false)) }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
