import { resolve } from 'node:path'

export function argvFor(root, config, team, role, permission) {
  const runner = config.runners?.[role] ?? config.runner ?? 'codex'
  switch (runner) {
    case 'codex':
      return ['codex', 'exec', '--json', '--ephemeral', '--no-read-memories', '--sandbox', permission, '-']
    case 'dsh': {
      const patch = config.dshPatches?.[role]
      const overlay = patch == null ? [] : ['--patch', resolve(root, patch)]
      return ['dsh', 'headless', ...overlay, '--json', '--permission-mode', permission, '--approval-policy', 'never', '-']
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
