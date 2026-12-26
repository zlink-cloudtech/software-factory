import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export function dshPackageName(team = 'standard') {
  const id = typeof team === 'string' ? team : team?.id
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(id)) throw Error('Invalid DSH team')
  return `software-factory-${id}-dsh`
}

// Web disables the built-in host skill-filesystem row. Insert a separate,
// named provider in the global skill registry shared by web presets and CLI.
export function dshPatch(team = 'standard') {
  const id = typeof team === 'string' ? team : team?.id
  const name = dshPackageName(team)
  return [
    '- insert:',
    '    - id: software-factory-' + id + '-skills',
    "      name: '@deepseek-ai/dsh-skill-filesystem'",
    '      config:',
    '        providerName: software-factory-' + id,
    '        includeDefaultRoots: false',
    '        customSkillDirs:',
    // DSH resolves baseUrl to the profile, not the bundle. Follow its package
    // dependency so that relocation and link: upgrades keep working.
    `          - !!js "process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('${name}/package.json')), 'skills')"`,
    ''
  ].join('\n')
}

function bundleName(directory) {
  try {
    if (!isAbsolute(directory) || !lstatSync(directory).isDirectory()) throw Error()
    for (const file of ['package.json', 'cordis.patch.yml']) {
      if (!lstatSync(join(directory, file)).isFile()) throw Error()
    }
    const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    if (typeof pkg.name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(pkg.name) ||
        !['cordis.patch.yml', './cordis.patch.yml'].includes(pkg.dsh?.bundle?.patch)) throw Error()
    return pkg.name
  } catch { throw Error('无效的 DSH 本地插件包，请核对 package.json 和 cordis.patch.yml') }
}

export function installDsh({ directory, profile = 'web', dryRun = false }) {
  if (typeof profile !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(profile)) throw Error('无效的 DSH profile')
  const packageName = bundleName(directory)
  const result = { profile, packageName, dryRun, method: 'link' }
  if (dryRun) return result
  // Pass an absolute link to the persistent bundle. Let DSH own its profile,
  // lockfile and upgrades. Never include subprocess output in logs or errors.
  const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
  const target = join(home, 'profiles', profile)
  try {
    execFileSync('dsh', ['plugin', '--profile', profile, 'add', 'link:' + realpathSync(directory)], {
      cwd: tmpdir(), env: { ...process.env, DSH_HOME: home }, stdio: 'ignore', timeout: 120000
    })
  } catch { throw Error('DSH 插件安装失败，请检查本机 dsh 命令及目标 profile') }
  try {
    const config = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
    const bundles = config.dsh?.profile?.bundles
    if (!Array.isArray(bundles) || !bundles.includes(packageName) ||
        realpathSync(join(target, 'node_modules', packageName)) !== realpathSync(directory)) throw Error()
  } catch { throw Error('无法确认 DSH profile 中的 bundle 注册及链接，请检查目标 profile') }
  return { ...result, registered: true }
}
