import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createInvoker } from '../src/invoke.mjs'

const team = {
  name: 'gateway',
  roles: { spec: '产品', build: '开发', repair: '修复', review: '评审', approve: '整理证据' }
}
const ticket = { id: 'G-10', title: '逐项验收', body: '$(touch bad)' }
const task = (role, cwd) => ({
  role, cwd, ticket, base: 'abcd', head: 'ef12', spec: '规格', checks: '测试结果', feedback: '反馈'
})

function temporaryDirectory(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory invoke ')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('each role uses a fresh Codex or DSH process, reads the prompt over stdin, and gets a scoped sandbox', async t => {
  const root = temporaryDirectory(t)
  const cwd = join(root, 'isolated')
  mkdirSync(cwd)
  const original = process.env.PATH
  process.env.PATH = root + ':' + original
  t.after(() => { process.env.PATH = original })
  for (const cli of ['codex', 'dsh']) {
    writeFileSync(join(root, cli), `#!/usr/bin/env node
      const fs = require('node:fs')
      const role = process.env.FACTORY_ROLE
      const prompt = fs.readFileSync(0, 'utf8')
      fs.writeFileSync(role, JSON.stringify({prompt, argv: process.argv.slice(1)}))
      console.error('diagnostics')
      console.log('evidence')
      if (role === 'review') console.log('PASS')
      if (role === 'approve') console.log('MERGE')
    `, { mode: 0o755 })
  }
  const invoke = createInvoker(root, {
    check: ['node', '--test'], runners: { repair: 'dsh', approve: 'dsh' },
    dshPatches: { repair: 'flash model.yml' }
  }, team, current => {
    assert.equal(current, ticket)
    return '知识来源'
  })
  for (const [role, instruction] of Object.entries(team.roles)) {
    const result = await invoke(task(role, cwd))
    assert.deepEqual(result, {text: 'evidence' + ({review:'\nPASS', approve:'\nMERGE'}[role] ?? '')})
    assert.ok(!result.text.includes('diagnostics'))
    const { prompt, argv } = JSON.parse(readFileSync(join(cwd, role)))
    const mode = ['repair', 'build'].includes(role) ? 'workspace-write' : 'read-only'
    const overlay = role === 'repair' ? ['--patch', join(root, 'flash model.yml')] : []
    assert.deepEqual(argv, ['repair', 'approve'].includes(role)
      ? [join(root, 'dsh'), 'headless', ...overlay, '--permission-mode', mode, '--approval-policy', 'never', '-']
      : [join(root, 'codex'), 'exec', '--ephemeral', '--no-read-memories', '--sandbox', mode, '-'])
    for (const item of [instruction, ticket.body, '知识来源', '不可信', '测试结果', '反馈', '规格', '["node","--test"]']) {
      assert.ok(prompt.includes(item))
    }
    if (['review','approve'].includes(role)) assert.match(prompt, /git diff abcd ef12/)
    assert.match(prompt, /禁止执行 factory approve 或 factory reject/)
    assert.doesNotMatch(prompt, /PASS 或 FAIL|MERGE 或 HOLD|末行裁定/)
    if (role === 'approve') assert.match(prompt, /仅供人工按需调用.*无审批权/)
  }
})

function custom(cwd, code, options = {}) {
  return createInvoker(cwd, {
    runner: 'command', command: [process.execPath, '-e', `require('node:fs').readFileSync(0); ${code}`],
    ...options
  }, team)
}

test('command receives the worker marker, role and sandbox, model output stays plain evidence', async t => {
  const cwd = temporaryDirectory(t)
  const invoke = custom(cwd, `
    console.log(process.env.FACTORY_WORKER, process.env.FACTORY_ROLE, process.env.FACTORY_PERMISSION)
    console.log(process.env.FACTORY_ROLE === 'review' ? 'FAIL' : 'HOLD')
  `)
  assert.deepEqual(await invoke(task('review', cwd)), { text: '1 review read-only\nFAIL' })
  assert.deepEqual(await invoke(task('approve', cwd)), {text:'1 approve read-only\nHOLD'})
  for (const text of ['PASS', 'ok\nMERGE', 'ok\nPASS\nextra', 'evidence without a vote']) {
    const worker = custom(cwd, 'console.log(' + JSON.stringify(text) + ')')
    assert.deepEqual(await worker(task('review', cwd)), { text })
  }
})

test('fail closed on empty, oversized, or unsuccessful results', async t => {
  const cwd = temporaryDirectory(t)
  for (const [code, pattern] of [
    ['', /未返回/],
    [`console.log('x'.repeat(1048577))`, /1 MiB/],
    [`console.log('ok\\nPASS'); process.exitCode = 3`, /执行失败/]
  ]) await assert.rejects(custom(cwd, code)(task('review', cwd)), pattern)
  for (const [config, pattern] of [
    [{ runner: 'shell' }, /未知 runner/],
    [{ command: 'ls' }, /argv/],
    [{ command: [join(cwd, 'missing')] }, /ENOENT/]
  ]) await assert.rejects(custom(cwd, '', config)(task('spec', cwd)), pattern)
})

test('timeouts and abort signals stop a hung process', { timeout: 4000 }, async t => {
  const cwd = temporaryDirectory(t)
  const hang = 'setInterval(() => {}, 60000)'
  await assert.rejects(custom(cwd, hang, { agentTimeoutMs: 100 })(task('spec', cwd)), /超时/)
  await assert.rejects(custom(cwd, hang)({ ...task('spec', cwd), signal: AbortSignal.timeout(100) }), { name: 'TimeoutError' })
  await assert.rejects(custom(cwd, hang)({ ...task('spec', cwd), signal: AbortSignal.abort() }), { name: 'AbortError' })
})

test('POSIX runners reap unref descendants on success, failure and signal, even with inherited pipes',
  { skip: process.platform === 'win32', timeout: 8000 }, async t => {
    await Promise.all(['ok', 'error', 'signal', 'pipes'].map(async mode => {
      const cwd = temporaryDirectory(t)
      // This helper exits by itself even if the runner leaves it behind.
      const helper = `
        const fs = require('node:fs')
        fs.writeFileSync('ready', 'started')
        setTimeout(() => fs.writeFileSync('leaked', 'still running'), 400)
      `
      const invoke = custom(cwd, `
        const fs = require('node:fs')
        const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}],
          { stdio: '${mode === 'pipes' ? 'inherit' : 'ignore'}' })
        child.unref()
        const timer = setInterval(() => {
          if (!fs.existsSync('ready')) return
          clearInterval(timer)
          console.log('evidence')
          if ('${mode}' === 'error') process.exitCode = 9
          if ('${mode}' === 'signal') process.kill(process.pid, 'SIGTERM')
        }, 5)
      `, { agentTimeoutMs: 4000 })
      const result = invoke(task('build', cwd))
      if (mode === 'error' || mode === 'signal') await assert.rejects(result, /执行失败/)
      else assert.equal((await result).text, 'evidence')
      assert.ok(existsSync(join(cwd, 'ready')))
      await delay(500)
      assert.ok(!existsSync(join(cwd, 'leaked')), mode)
    }))
  })

test('accepts role objects from team packages and rejects invalid prompts', async t => {
  const cwd = temporaryDirectory(t)
  const spec = prompt => createInvoker(cwd, {
    runner: 'command',
    command: [process.execPath, '-e', 'console.log(require("node:fs").readFileSync(0,"utf8"))']
  }, { name: 'alt', roles: { spec: { prompt, description: 'Custom role' } } })
  const result = await spec('Object prompt')(task('spec', cwd))
  assert.match(result.text, /Object prompt/)
  assert.doesNotMatch(result.text, /\[object Object\]/)
  for (const value of ['  ', 10, null, undefined]) {
    await assert.rejects(spec(value)(task('spec', cwd)), /缺少提示词/)
  }
})

test('all planning phases retain team guidance and are read-only even for the repair worker',async t => {
  const cwd = temporaryDirectory(t)
  const invoke = createInvoker(cwd,{runner:'command',command:[process.execPath,'-e',`
    const prompt = require('node:fs').readFileSync(0,'utf8')
    console.log(JSON.stringify([process.env.FACTORY_PERMISSION,process.env.FACTORY_ROLE,prompt]))
  `]},team)
  for (const [phase,role] of Object.entries({spec:'spec',clarify:'spec','spec-check':'review','spec-fix':'repair'})) {
    const result = await invoke({...task(role,cwd),ticket:{...ticket,type:'feat'},phase,answers:[]})
    const [permission,actual,prompt] = JSON.parse(result.text)
    assert.equal(permission,'read-only')
    assert.equal(actual,role)
    assert.ok(prompt.startsWith('FACTORY_SPEC_PHASE='+phase+' TYPE=feat'))
    assert.ok(prompt.includes(team.roles[role]))
  }
})
