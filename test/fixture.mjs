import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runService } from '../src/core/run.mjs'
import { storeFor } from '../src/local/store.mjs'
import { workspaceAt } from '../src/local/workspace.mjs'
import { digest } from '../src/identity.mjs'

export const planReadPaths = new Set(['sum.js'])
export const plan = {
  questions: [],
  spec: { background: 'Wrong result', scenarios: ['Add integers'], constraints: [], goal: 'Fix addition', scope: ['Arithmetic'], nonGoals: ['Other operators'],
    facts: [{ source: 'sum.js', text: 'The function currently subtracts.' }], assumptions: [], hostChecks: [] },
  criteria: [{ id: 'A', text: 'Add both operands', verify: 'The project test verifies the sum' }],
}
export const design = {
  impacts: [{ level: 'module', name: 'sum', source: 'sum.js', change: 'Fix sum', risk: 'Sign', regression: 'sum.test.js' }],
  solution: 'Add both operands',
  iterations: [{ goal: 'MVP', criteria: ['A'], completion: 'Sum works' }],
  tasks: [{ id: 'T1', iteration: 1, round: 1, objective: 'Fix sum', criteria: ['A'], dependsOn: [],
    writePaths: ['sum.js', 'sum.test.js'], deliverables: ['sum'], testPaths: ['sum.test.js'], verification: 'Run tests' }]
}
export const designReview = {
  evidence: ['impact', 'solution', 'iterations', 'dependencies', 'verification']
    .map(id => ({ id, satisfied: true, reason: 'Checked sum.js' })),
  findings: [], productIssues: []
}
export const review = { evidence: [{ id: 'A', satisfied: true, reason: 'sum.js adds a and b.' }], findings: [] }
export function checked(exitCode = 0) {
  return { exitCode, signal: null, timedOut: false, aborted: false,
    sandbox: { mode: 'workspace-write', enforcement: 'full', denied: false } }
}

export function project(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'factory fixture-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const home = join(temp, 'home')
  const directory = join(temp, 'project')
  mkdirSync(home)
  mkdirSync(directory)
  const root = workspaceAt(directory).root
  const env = {
    PATH: process.env.PATH, HOME: home, DSH_HOME: join(home, '.dsh'), GIT_CONFIG_NOSYSTEM: '1',
    LANG: 'en_US.UTF-8', USER: 'factory-fixture', TMPDIR: tmpdir()
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  const write = (path, text) => writeFileSync(join(root, path), text)
  const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture') }
  git('init', '-q', '-b', 'topic')
  git('config', 'user.name', 'Local test')
  git('config', 'user.email', 'fixture@example.invalid')
  write('.gitignore', 'scratch/\n')
  write('package.json', '{"name":"fixture","scripts":{"test":"node --test"}}\n')
  write('sum.js', 'module.exports = (a, b) => a - b\n')
  write('sum.test.js', "require('node:assert/strict').equal(require('./sum')(2, 1), 3)\n")
  commit()
  return { temp, home, root, env, git, write, commit }
}

export function scenario(t, changes = {}) {
  const projectFiles = project(t)
  const { root, home, write } = projectFiles
  const store = storeFor(root, home)
  const workspace = workspaceAt(root)
  const children = []
  const host = {
    assertLocal() {},
    ask: async q => ({ answers: [{ id: q.id, selected: [q.options[0].label] }] }),
    capacity: () => 4,
    confirm: async () => 'rejected',
    check: async () => checked(),
    async delegate(ctx) {
      const { run, view, childId } = ctx
      const child = digest(childId)
      children.push({ stage: run.stage, child })
      const output = { product: plan, architect: design, design_review: designReview }[run.stage]
      if (output) return { child, output: structuredClone(output), readPaths: planReadPaths }
      if (run.stage === 'review') return { child, output: structuredClone(review), inspected: new Set(['sum.js']) }
      const after = 'module.exports = (a, b) => a + b\n' + '\n'.repeat(run.candidates.length)
      view.allow('sum.js', true)
      write('sum.js', after)
      view.record('sum.js', { path: join(root, 'sum.js'), after })
      return { child, output: { summary: 'Fix addition' } }
    },
    ...changes
  }
  const service = (sessionId = 'caller') => runService({ workspace, store, host, sessionId })
  const call = service()
  const signal = new AbortController().signal
  const target = () => {
    const { id, revision } = store.latest()
    return { id, revision }
  }
  const start = (request = 'Fix addition') => call('factory_start', { request }, signal)
  const step = (args = {}, abort = signal) => call('factory_step', { ...target(), ...args }, abort)
  async function toBuild() {
    for (const stage of ['confirm_spec', 'architect', 'design_review', 'build']) {
      const result = await step()
      if (result.run.stage !== stage) throw Error('Expected ' + stage + ', got ' + JSON.stringify(result.run))
    }
  }
  return { toBuild, ...projectFiles, store, workspace, host, children, start, step, service, call, signal, target }
}
