import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { dshHome, verifyDshProfile, registration } from './dsh-profile.mjs'
import { permissionFor, WORKER_BOUNDARY } from '../contract.mjs'

export function dshPackageName(team = 'standard') {
  const id = typeof team === 'string' ? team : team?.id
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(id)) throw Error('Invalid DSH team')
  return `software-factory-${id}-dsh`
}

// baseUrl is the target profile. The link is resolved by DSH at load time.
const skillDir = name => "process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('" + name + "/package.json')), 'skills')"
const web = "process.getBuiltinModule('node:path').basename(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('./package.json'))) === 'web'"

// A bundle owns both the shared skills and its selectable Agent Presets.
// Leave the profile's default preset, model routing and permission mode alone.
function presetRows(team) {
  const namespace = 'software-factory.' + team.id
  const roleId = role => namespace + '.' + role.name
  const plugin = (id, config) => ({ id, name: '@deepseek-ai/dsh-' + id, config })
  return [team.coordinator, ...team.roles].flatMap(role => {
    const lead = role === team.coordinator
    const id = lead ? namespace : roleId(role)
    const writable = permissionFor(role.name) === 'workspace-write'
    const prefix = [
      role.prompt, WORKER_BOUNDARY,
      'Load the ' + team.id + '-dsh-' + role.name + ' skill before acting.',
      ...(lead ? [
        'Delegate via subagent with agent_preset set to the corresponding role ID. Children share this workspace.',
        'Use build or repair only in an assigned isolated worktree with explicit write authorization.',
        'Keep review independent. Never delegate approvals. Only the factory engine runs the pipeline and gates.'
      ] : [])
    ].join('\n')
    const plugins = [
      plugin('skill-filesystem', {providerName:'software-factory-'+team.id,includeDefaultRoots:false,customSkillDirs:['__factory_skills__']}),
      plugin('persona', { prefix }),
      plugin('agent-instructions', { maxBytes: 65536 }),
      plugin('tool-skill', {excludedSkills:role.name==='approve' ? [] : [team.id+'-dsh-approve']}),
      plugin('tool-subagent-control', { interrupt: false }),
      plugin('tool-fs', { write: writable, edit: writable }),
      plugin('tool-fs-search', { sampleOverCapGlobResults: false })
    ]
    if (writable) plugins.push(plugin('tool-bash'))
    if (lead) plugins.push(plugin('tool-subagent', {
      provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true,
      allowedAgentPresets: team.roles.filter(role => ['spec','tech','build','review','repair'].includes(role.name)).map(roleId), agentPreset: namespace + '.tech'
    }))
    const name = 'Software Factory · ' + team.id + (lead ? '' : ' · ' + role.name)
    // JSON flow mappings preserve arbitrary prompt text as inert YAML data.
    return [
      '    - id: preset-' + id,
      "      name: '@deepseek-ai/dsh-agent-preset'",
      '      config: ' + JSON.stringify({ id, name, description: role.description, plugins })
        .replace('"__factory_skills__"', () => '!!js ' + JSON.stringify(skillDir(dshPackageName(team))))
    ]
  })
}

// Headless sessions have no preset selector. Expose the linked skills to
// those sessions, but mount them only inside our own presets on web.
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
    '        customSkillDirs: !!js ' + JSON.stringify(web+' ? [] : ['+skillDir(name)+']'),
    ...(team?.roles ? presetRows(team) : []),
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
  const home = dshHome()
  const registered = registration(directory,profile,packageName)
  verifyDshProfile(directory, profile, packageName, { proposed:true })
  if (registered) return { ...result, registered:true }
  try {
    execFileSync('dsh', ['plugin', '--profile', profile, 'add', 'link:' + realpathSync(directory)], {
      cwd: tmpdir(), env: { ...process.env, DSH_HOME: home }, stdio: 'ignore', timeout: 120000
    })
  } catch { throw Error('DSH 插件安装失败，请检查本机 dsh 命令及目标 profile') }
  try {
    if (!registration(directory,profile,packageName)) throw Error()
  } catch { throw Error('无法确认 DSH profile 中的 bundle 注册及链接，请检查目标 profile') }
  verifyDshProfile(directory, profile, packageName)
  return { ...result, registered: true }
}
