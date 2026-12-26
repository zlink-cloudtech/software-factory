// Native plugin descriptors. The Node CLI is shared by every installation.
import { dshPatch, dshPackageName } from './dsh.mjs'
import { WORKFLOW } from '../contract.mjs'
import { renderPanel } from './panel.mjs'

function metadata({ pkg, team }) {
  return { name: 'factory-' + team.id, version: pkg.version || '0.0.0', description: team.description }
}

export function nativePackage(ctx) {
  const meta = metadata(ctx)
  return {
    ...meta, name: ctx.target === 'dsh' ? dshPackageName(ctx.team.id) : meta.name + '-' + ctx.target, type: 'module', private: true,
    ...(ctx.target === 'dsh' ? {
      keywords: ['dsh', 'dsh-bundle'],
      exports: { './package.json': './package.json', './cordis.patch.yml': './cordis.patch.yml' },
      files: ['cordis.patch.yml', 'skills', 'workflow.json', 'manifest.json', 'AGENTS.md', '.agents/skills', 'teams'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    } : {})
  }
}

const jsonFile = (path, data) => ({ path, content: JSON.stringify(data, null, 2) + '\n' })

export function nativeFiles(ctx, renderSkill) {
  const { team, target } = ctx
  const meta = metadata(ctx)
  if (target === 'orca') {
    return [
      jsonFile('orca-plugin.json', {
        manifestVersion: 2, id: meta.name, publisher: 'software-factory',
        name: 'Software Factory · ' + team.id, version: meta.version,
        description: '岗位、工作流程与软件工厂操作指南',
        engines: { orca: '>=1.4.246' }, execution: 'sandboxed-ui', pluginApi: 1,
        contributes: { panels: [{ id: 'factory', title: '软件工厂', icon: 'puzzle', entry: 'panel/index.html' }] },
        capabilities: []
      }),
      { path: 'panel/index.html', content: renderPanel({ team: team.orcaTeam?.name ?? team.id, bots: team.bots, stages: WORKFLOW }) }
    ]
  }
  if (target !== 'codex' && target !== 'dsh') return []
  const prefix = team.id + (target === 'dsh' ? '-dsh-' : '-')
  const skills = [team.coordinator, ...team.roles].map(role => ({
    path: 'skills/' + prefix + role.name + '/SKILL.md',
    content: renderSkill(ctx, role)
  }))
  if (target === 'codex') return [
    jsonFile('plugin.json', meta),
    jsonFile('.codex-plugin/plugin.json', { ...meta, skills: './skills/' }),
    ...skills
  ]
  return [{ path: 'cordis.patch.yml', content: dshPatch(team.id) }, ...skills]
}
