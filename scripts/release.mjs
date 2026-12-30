import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const base = 'main'
const versionParts = ['major', 'minor', 'patch']

function run(command, args, cwd) {
  try {
    return execFileSync(command, args, {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' }
    }).trimEnd()
  } catch (error) {
    if (error.code === 'ENOENT') throw Error(`Install ${command} and try again.`)
    throw Error(`${command} ${args[0]} failed. Check Git configuration, GitHub access, and network connectivity before retrying.`)
  }
}

const git = (...args) => run('git', args)
const gh = (...args) => run('gh', args)
const manifests = ['package.json', 'src/dsh/package.json']
const manifestAt = (commit, path = manifests[0]) => JSON.parse(git('show', `${commit}:${path}`))

function githubRepository(url) {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url)
  if (!match || ['.', '..'].includes(match[2])) throw Error('origin must point to a single github.com repository.')
  return `${match[1]}/${match[2]}`
}

function nextVersion(version, part) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw Error('package.json must use a stable major.minor.patch version.')
  }
  return version.split('.').map((value, index) => {
    if (index < part) return value
    if (index === part) return BigInt(value) + 1n
    return 0
  }).join('.')
}

function createCommit(baseCommit, manifest) {
  const directory = mkdtempSync(join(tmpdir(), 'factory-release-'))
  try {
    git('worktree', 'add', '--detach', directory, baseCommit)
  } catch (error) {
    rmdirSync(directory)
    throw error
  }
  const worktreeGit = (...args) => run('git', args, directory)
  try {
    for (const path of manifests) {
      const pkg = { ...manifestAt(baseCommit, path), version: manifest.version }
      writeFileSync(join(directory, path), JSON.stringify(pkg, null, 2) + '\n')
    }
    worktreeGit('add', '--', ...manifests)
    worktreeGit('commit', '-m', `chore: release ${manifest.version}`)
    return worktreeGit('rev-parse', 'HEAD')
  } finally {
    git('worktree', 'remove', '--force', directory)
  }
}

function verifyReleaseBranch(head, baseCommit, previousVersion, version) {
  const parents = git('show', '-s', '--format=%P', head).split(' ')
  const [parent] = parents
  if (parents.length !== 1 || !parent || git('merge-base', parent, baseCommit) !== parent ||
      git('diff', '--name-only', parent, head) !== manifests.join('\n')) {
    throw Error('The existing release branch is not a version-only change based on main.')
  }
  for (const path of manifests) {
    const before = manifestAt(parent, path)
    const after = manifestAt(head, path)
    if (before.version !== previousVersion || JSON.stringify({ ...before, version }) !== JSON.stringify(after)) {
      throw Error('The existing release branch does not contain the requested version bump.')
    }
  }
}

function release(args) {
  const part = versionParts.indexOf(args[0])
  if (args.length !== 1 || part < 0) throw Error('Usage: npm run release -- <major|minor|patch>')

  const repository = githubRepository(git('remote', 'get-url', '--all', 'origin'))
  const pushRepository = githubRepository(git('remote', 'get-url', '--push', '--all', 'origin'))
  if (repository.toLowerCase() !== pushRepository.toLowerCase()) {
    throw Error('origin fetch and push must point to the same repository.')
  }

  gh('auth', 'status', '--hostname', 'github.com')
  git('fetch', '--no-tags', 'origin', `refs/heads/${base}`)
  const baseCommit = git('rev-parse', 'FETCH_HEAD')
  const manifest = manifestAt(baseCommit)
  const version = nextVersion(manifest.version, part)
  const branch = `release/v${version}`
  const ref = `refs/heads/${branch}`
  const existing = git('ls-remote', '--refs', 'origin', ref)

  if (existing) git('fetch', '--no-tags', 'origin', ref)
  const head = existing
    ? git('rev-parse', 'FETCH_HEAD')
    : createCommit(baseCommit, { ...manifest, version })
  verifyReleaseBranch(head, baseCommit, manifest.version, version)

  if (!existing) {
    git('-c', 'remote.origin.mirror=false', 'push', '--no-follow-tags', '--recurse-submodules=no',
      `--force-with-lease=${ref}:`, 'origin', `${head}:${ref}`)
  }

  const pulls = JSON.parse(gh('api', '--hostname', 'github.com', '--method', 'GET', `repos/${repository}/pulls`,
    '-f', 'state=open', '-f', `base=${base}`, '-f', `head=${repository.split('/')[0]}:${branch}`))
  if (pulls.length > 1) throw Error(`Multiple release PRs use ${branch}.`)
  if (pulls.length === 1) {
    if (pulls[0].head.sha !== head) throw Error(`The release PR head changed. Check ${branch} and retry.`)
    return pulls[0].html_url
  }
  return gh('pr', 'create', '--repo', repository, '--base', base, '--head', branch,
    '--title', `chore: release ${version}`,
    '--body', `Bump the package version from ${manifest.version} to ${version}. After merging, tag the PR merge result as v${version} to publish to npm.`)
}

try {
  console.log(release(process.argv.slice(2)))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
