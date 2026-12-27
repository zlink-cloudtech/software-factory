import { withoutApprovalKeys } from '../approval.mjs'
// Delegate isolation and removal exclusively to the selected worktree CLI.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

function command(cwd, file, args) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
      env: { ...withoutApprovalKeys(process.env), GIT_TERMINAL_PROMPT: '0' }
    }, (error, stdout) => {
      if (error) reject(new Error(`${file} ${args.slice(0, 2).join(' ')} failed (${error.code ?? error.signal})`))
      else resolve(stdout)
    })
    child.stdin.end()
  })
}
const git = (cwd, ...args) => command(cwd, 'git', args)

async function orca(root, ...args) {
  const local = process.env.ORCA_ENVIRONMENT || process.env.ORCA_PAIRING_CODE ? ['--environment', 'local'] : []
  const reply = JSON.parse(await command(root, 'orca', ['worktree', ...args, ...local, '--json']))
  if (!reply.ok || !reply.result) throw Error('Orca worktree ' + args[0] + ' failed')
  return reply.result
}

async function inspect(cwd) {
  const info = await git(cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel',
    '--git-common-dir', '--absolute-git-dir', 'HEAD', '--symbolic-full-name', 'HEAD')
  const [top, common, admin, head, branch] = info.trimEnd().split('\n')
  if (top !== cwd || !branch) throw Error('Unexpected worktree root')
  return { common, admin, head, branch: branch === 'HEAD' ? '' : branch.replace(/^refs\/heads\//, '') }
}

export function workspaceProvider(root, config = {}) {
  const { workspaceProvider: provider = config.runner === 'orca' ? 'orca' : 'git' } = config
  if (!['git', 'orca'].includes(provider)) throw Error('Unknown workspaceProvider')
  root = realpathSync(root)
  const active = new WeakMap()

  async function acquire({ purpose, ref, id, attempt, out }) {
    if (typeof purpose !== 'string' || !/^(work|inspection-\d+|integration)$/.test(purpose) ||
        typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(id) || !Number.isSafeInteger(attempt) || attempt < 1 ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref)) throw Error('Invalid workspace request')
    const origin = await inspect(root)
    const previous = (await git(root, 'worktree', 'list', '--porcelain', '-z')).split('\0')
    let cwd, branch, worktreeId
    if (provider === 'git') {
      cwd = join(realpathSync(out), purpose)
      if (lstatSync(cwd, { throwIfNoEntry: false })) throw Error('Workspace already existed')
      branch = purpose === 'work' ? `factory/${id}/${attempt}` : ''
      await git(root, 'worktree', 'add', ...(branch ? ['-b', branch] : ['--detach']), cwd, ref)
    } else {
      const name = `factory-${purpose}-${randomUUID().slice(0, 12)}`
      const { worktree } = await orca(root, 'create', '--repo', 'path:' + root, '--name', name,
        '--base-branch', ref, '--setup', 'skip', '--no-parent')
      if (!worktree || worktree.isMainWorktree || typeof worktree.path !== 'string' || !isAbsolute(worktree.path) ||
          typeof worktree.id !== 'string' || !worktree.id ||
          (worktree.repoId && worktree.id !== worktree.repoId + '::' + worktree.path)) {
        throw Error('Unexpected Orca worktree receipt')
      }
      worktreeId = worktree.id
      cwd = realpathSync(worktree.path)
      branch = worktree.branch.replace(/^refs\/heads\//, '')
    }
    if (cwd === root || previous.includes('worktree ' + cwd)) throw Error('Workspace already existed')
    const created = await inspect(cwd)
    if (created.common !== origin.common || created.admin === origin.admin ||
        created.head !== ref || created.branch !== branch) throw Error('Unexpected worktree checkout')
    const lease = Object.freeze({ cwd, branch, provider, worktreeId })
    active.set(lease, { created, inode: lstatSync(cwd).ino, purpose, id, attempt })
    return lease
  }

  async function release(lease,pinned) {
    const record = active.get(lease)
    if (!record) throw Error('Not an active workspace allocation')
    active.delete(lease) // A lost CLI receipt is not permission to remove a second time.
    const { cwd, branch, worktreeId } = lease
    const actual = await inspect(cwd)
    if (record.inode !== lstatSync(cwd).ino || record.created.admin !== actual.admin ||
        actual.branch !== branch || actual.common !== record.created.common) throw Error('Workspace identity changed')
    if (await git(cwd, 'status', '--porcelain', '--untracked-files=all')) throw Error('Dirty workspace retained')
    if (record.created.head !== actual.head) {
      // Keep unmerged work unless the engine preserved this exact commit
      // under the same ticket's dedicated PR reference.
      if (pinned !== undefined) {
        const ref = 'refs/factory/pr/' + record.id + '/' + record.attempt + '/' +
          (record.purpose === 'work' ? 'head' : 'integration/' + actual.head)
        if (!['work','integration'].includes(record.purpose) || pinned !== ref || (await git(root,'rev-parse','--verify',ref)).trim() !== actual.head)
          throw Error('Unverified PR workspace reference')
      } else await git(root, 'merge-base', '--is-ancestor', actual.head, 'HEAD')
    }
    if (provider === 'git') await git(root, 'worktree', 'remove', cwd)
    else await orca(root, 'rm', '--worktree', 'id:' + worktreeId)
  }

  return { acquire, release }
}
