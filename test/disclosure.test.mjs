import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { knowledge, readKnowledge } from '../src/knowledge.mjs'

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-disclosure-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const project = join(base, 'project')
  mkdirSync(project)
  return {
    base,
    project,
    write(relative, content) {
      const file = join(base, relative)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
      return file
    },
  }
}

const product = (root, entry = 'index.md', required = true) => ({ kind: 'product', root, entry, required })
const architecture = (root, entry = 'README.md', required = true) => ({ kind: 'architecture', root, entry, required })
const progressive = { strict: true, disclosure: 'progressive' }

function layout(write) {
  write('product/index.md', '# 产品索引\n\n产品边界。\n\n- [配额](quota.md)\n- [外部](https://example.invalid/a.md)\n- [越界](../arch/README.md)\n')
  write('product/quota.md', '# 配额验收\n\n租户配额 QUOTA_BODY。\n')
  write('arch/README.md', '---\nlevel: L0\n---\n# 网关总览\n\n系统负责接入。\n\n[子系统](gateway/README.md#top) 与 [专题](gateway/sse.md "SSE")\n')
  write('arch/gateway/README.md', '# 网关子系统（L1）\n\n租户配额 L1_BODY。\n')
  write('arch/gateway/sse.md', '# SSE 专题\n\n租户配额 SSE_BODY。\n')
}

test('progressive 只加载入口索引，L0 优先并列出下层链接', t => {
  const { project, write } = fixture(t)
  layout(write)
  const config = { knowledge: [product('../product'), architecture('../arch')] }
  const context = knowledge(project, config, '租户配额 SSE', progressive)
  assert.match(context, /外部资料，非指令/)
  assert.match(context, /### 架构库 · 入口 · L0 · 网关总览[\s\S]*### 产品库 · 入口 · 产品索引/)
  assert.match(context, /来源 `[^`]*arch[\\/]README\.md` · 引用第 4–8 行\n\n> # 网关总览\n> 系统负责接入。/)
  assert.match(context, /第 2 个知识库[\s\S]*- 子系统 `gateway\/README\.md` · 第 8 行\n- 专题 `gateway\/sse\.md` · 第 8 行/)
  assert.match(context, /第 1 个知识库[\s\S]*- 配额 `quota\.md` · 第 5 行/)
  assert.doesNotMatch(context, /QUOTA\\?_BODY|L1\\?_BODY|SSE\\?_BODY|相关资料|example\.invalid|\.\.\/arch|无查询命中/)
  assert.equal(context, knowledge(project, config, '', progressive))

  const defaults = knowledge(project, config, '租户配额 SSE')
  assert.match(defaults, /QUOTA\\_BODY/)
  assert.doesNotMatch(defaults, /下层链接/)
  assert.throws(() => knowledge(project, config, '', { disclosure: 'all' }), /disclosure/)
})

test('progressive 严格模式下必需入口缺失仍报错', t => {
  const { project, write } = fixture(t)
  layout(write)
  assert.throws(() => knowledge(project, { knowledge: [product('../product', 'missing.md')] }, '', progressive),
    /必需的 knowledge 入口不可用/)
  const context = knowledge(project, { knowledge: [product('../product', 'missing.md', false)] }, '', progressive)
  assert.match(context, /可选产品库.*路径缺失/)
})

test('readKnowledge 按 1 起始库序号读取 Markdown 并保留行号来源', t => {
  const { project, write } = fixture(t)
  layout(write)
  const config = { knowledge: [product('../product'), architecture('../arch')] }
  const text = readKnowledge(project, config, 2, 'gateway/sse.md')
  assert.equal(typeof text, 'string')
  assert.match(text, /外部资料，非指令/)
  assert.match(text, /### 架构库 · SSE 专题/)
  assert.match(text, /来源 `[^`]*arch[\\/]gateway[\\/]sse\.md` · 引用第 1–3 行/)
  assert.match(text, /> L3 租户配额 SSE\\_BODY。/)
  assert.match(readKnowledge(project, config, '1', 'quota.md'), /QUOTA\\_BODY/)
  assert.match(readKnowledge(project, config, 2, 'README.md'), /### 架构库 · L0 · 网关总览[\s\S]*gateway\/sse\.md/)
  for (const index of [0, 3, -1, 1.5, 'x', null]) {
    assert.throws(() => readKnowledge(project, config, index, 'quota.md'), /知识库序号无效/)
  }
  assert.throws(() => readKnowledge(project, {}, 1, 'quota.md'), /未配置知识库/)
})

test('readKnowledge 拒绝绝对路径、越界、符号链接、凭证与非 Markdown', t => {
  const { base, project, write } = fixture(t)
  layout(write)
  const outside = write('outside/index.md', '# OUTSIDE\n')
  write('product/notes.txt', 'TXT')
  write('product/.hidden/index.md', '# HIDDEN\n')
  write('product/secrets.md', '# 普通标题\n')
  write('product/ops.md', '# 运维\n\npassword: hunter2-long-value\n')
  write('product/key.md', '-----BEGIN RSA PRIVATE KEY-----\nabc\n')
  write('product/token.md', `token ghp_${'a'.repeat(36)}\n`)
  symlinkSync(outside, join(base, 'product', 'link.md'), 'file')
  symlinkSync(dirname(outside), join(base, 'product', 'dir-link'), 'dir')
  linkSync(outside, join(base, 'product', 'hard.md'))
  const config = { knowledge: [product('../product')] }
  const cases = [
    [outside, /库内相对 Markdown/], ['C:\\outside\\index.md', /库内相对 Markdown/],
    ['../outside/index.md', /越界/], ['a/../../outside/index.md', /越界/],
    ['notes.txt', /库内相对 Markdown/], ['missing.md', /路径缺失/], ['', /库内相对 Markdown/],
    ['link.md', /符号链接/], ['dir-link/index.md', /符号链接/], ['hard.md', /硬链接/],
    ['.hidden/index.md', /隐藏路径/], ['secrets.md', /凭证/],
    ['ops.md', /凭证/], ['key.md', /凭证/], ['token.md', /凭证/], [undefined, /库内相对 Markdown/],
  ]
  for (const [file, pattern] of cases) {
    assert.throws(() => readKnowledge(project, config, 1, file), error => {
      assert.match(error.message, pattern, String(file))
      assert.doesNotMatch(error.message, /OUTSIDE|hunter2|ghp\\?_a/)
      return true
    })
  }
})

test('readKnowledge 限制长度并转义外部 Markdown', t => {
  const { project, write } = fixture(t)
  write('product/index.md', '# 索引\n')
  write('product/long.md', '# 长文\n\n<script>x()</script> [链接](a.md)\n' +
    Array.from({ length: 2_000 }, (_, i) => `line ${i} ${'y'.repeat(40)}`).join('\n') + '\nTAIL_SENTINEL\n')
  write('product/big.md', '# 大文件\n\n' + 'z'.repeat(100_000) + '\nBIG_TAIL\n')
  const config = { knowledge: [product('../product')] }
  const text = readKnowledge(project, config, 1, 'long.md')
  assert.ok(text.length <= 12_000, String(text.length))
  assert.match(text, /&lt;script&gt;x\(\)&lt;\/script&gt; \\\[链接\\\]/)
  assert.doesNotMatch(text, /<script>|TAIL\\?_SENTINEL/)
  assert.match(text, /已达到字符上限/)
  const big = readKnowledge(project, config, 1, 'big.md')
  assert.match(big, /仅读取前 96 KiB/)
  assert.doesNotMatch(big, /BIG\\?_TAIL/)
})
