#!/usr/bin/env node
import pkg from '../package.json' with { type: 'json' }
import { checkDocs, context } from '../src/cli/docs.mjs'
import { diagnose, format } from '../src/cli/diagnostics.mjs'
import { manageProfile } from '../src/cli/profile.mjs'
import { codeOf, ensure, failure } from '../src/core/errors.mjs'

const help = [
  'Software Factory ' + pkg.version + ' · DSH Web',
  '在项目根目录启动 dsh web，选择 Factory 预设，用自然语言提出需求。',
  '',
  '装配',
  '  factory install dsh [--dry-run]    为 Web 配置链接本包',
  '  factory uninstall dsh [--dry-run]  仅移除本包的链接与登记',
  '',
  '本地查询（请在项目根目录使用）',
  '  factory doctor                     检查安装与开始新运行的条件',
  '  factory status                     最近一次运行与当前现场是否一致',
  '  factory history [id]               最近 100 条阶段事件，可按运行 ID 筛选',
  '  factory metrics                    当前工作树累计指标与耗时',
  '  factory context                    本地文档入口与资料缺口',
  '  factory docs check                 校验工厂自带的双语手册',
  '',
  '以上命令可追加 --json。使用 factory --version 查看版本。'
].join('\n')

const args = process.argv.slice(2)
const json = args.at(-1) === '--json'
if (json) args.pop()
async function main([name, value, flag]) {
  if (!json && (args.length === 0 || (args.length === 1 && ['help', '-h', '--help'].includes(name)))) return help
  if (!json && args.length === 1 && ['--version', '-v'].includes(name)) return pkg.version
  if (['install', 'uninstall'].includes(name)) {
    ensure(value === 'dsh' && (args.length === 2 || (args.length === 3 && flag === '--dry-run')))
    return manageProfile(name, Boolean(flag))
  }
  if (name === 'docs' && args.length === 2 && value === 'check') return checkDocs()
  if (name === 'context' && args.length === 1) return context()
  if (name === 'history' && args.length === 2) {
    ensure(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value))
    return diagnose(name, value)
  }
  ensure(args.length === 1 && ['doctor', 'status', 'history', 'metrics'].includes(name))
  return diagnose(name)
}

const result = await main(args).catch(e => failure(codeOf(e)))
if (typeof result === 'string') console.log(result)
else {
  const output = json ? JSON.stringify(result) : format(result)
  if (result.ok || json) console.log(output)
  else console.error(output)
  if (!result.ok) process.exitCode = 1
}
