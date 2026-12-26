import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { botMap } from '../contract.mjs'

export function argvFor(root, config, team, role, permission) {
  const runner = config.runners?.[role] ?? config.runner ?? 'codex'
  switch (runner) {
    case 'orca': {
      if (!process.env.ORCA_TERMINAL_HANDLE?.trim()) throw new Error('Orca 运行器需要在 Orca 终端内启动（ORCA_TERMINAL_HANDLE）')
      const bot = botMap(team, config.orcaBots, config.orcaTeam)[role]
      const id = config.orcaTeam && config.orcaBotIds?.[role]
      return [process.execPath, fileURLToPath(new URL('../orca.mjs', import.meta.url)), bot, ...(id ? [id] : [])]
    }
    case 'codex':
      return ['codex', 'exec', '--ephemeral', '--no-read-memories', '--sandbox', permission, '-']
    case 'dsh': {
      const patch = config.dshPatches?.[role]
      const overlay = patch == null ? [] : ['--patch', resolve(root, patch)]
      return ['dsh', 'headless', ...overlay, '--permission-mode', permission, '--approval-policy', 'never', '-']
    }
    case 'command': {
      const argv = config.command
      if (!Array.isArray(argv) || !argv.every(arg => typeof arg === 'string') || !argv[0]?.trim()) {
        throw new Error('command 必须是包含可执行程序的 argv 数组')
      }
      return argv
    }
    default:
      throw new Error(`未知 runner ${runner}`)
  }
}
