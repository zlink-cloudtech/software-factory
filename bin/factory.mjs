#!/usr/bin/env node
// 软件工厂 CLI：process.cwd() 为目标项目根目录，source 为本可执行文件所在项目目录。
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join, resolve, sep, isAbsolute } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { ORCA_ROLES, orcaTeam, botMap, orcaGroupName, withTechRole } from '../src/contract.mjs'
import { issuePolicy } from '../src/issues.mjs'
import { specTemplate } from '../src/spec-schema.mjs'
import { docPolicy } from '../src/doc-policy.mjs'
import { tryAutoMerge } from '../src/auto-merge.mjs'
import { deliveryPolicy } from '../src/engine.mjs'
import { mergePolicy } from '../src/merge-policy.mjs'
import { TARGETS } from '../src/adapters/targets.mjs'
import { approvalKeyName, captureApprovalKeys } from '../src/approval.mjs'

// Keep advisory credentials out of all subprocesses, including Git hooks.
captureApprovalKeys()

const source = dirname(dirname(realpathSync(fileURLToPath(import.meta.url))))
const root = process.cwd()
const {telemetry:createTelemetry} = await import('../src/telemetry.mjs')
const telemetry = createTelemetry()
// Keep draft text, answers and quoted findings in explicit spec inspection.
const summary = ({planning,...ticket}) => ticket
const RUNNERS = TARGETS
const TEAM_RE = /^[a-z][a-z0-9-]{0,62}$/
const TICKET_RE = /^(?!.*\.\.)(?!.*\.(?:lock)?$)[a-z0-9][a-z0-9._-]{0,79}$/i

const HELP = `软件工厂 factory —— 项目命令在目标项目根目录运行，汇总看板可在任意目录运行

用法：
  factory build [orca|codex|dsh] [--team <团队>] [--out <目录>]
                                                        构建分发产物，默认全部平台，输出到当前目录的 dist/
  factory install <orca|codex|dsh> [--dry-run] [--bots] [--takeover] [--team <团队>]
                                                        在临时目录构建并安装到目标运行器，不改动任何 dist/
                                                        --bots 为团队岗位映射的 Orca 机器人安装技能（仅 orca）
                                                        --takeover 含 --bots，备份并替换这些机器人的 SOUL.md，不改 bot.json
                                                        未命名的团队可使用 .factory/config.json 与 .factory/local.json 的 orcaBots
  factory install <codex|orca> --activate [--approve <指纹>]  调用原生插件管理器，指纹仅供 Orca 使用
  factory install dsh [--profile <名称> | --project-only]  默认通过 dsh plugin 注册至 web，--project-only 只生成项目包
  factory install orca --team-name <实例名> --bot-prefix <前缀>  选择独立实例，--team 仍指定模板
  factory install orca --setup [--team-name <实例名>]   从普通终端引导机主新建七岗并同步群，无需已有机器人
  factory install orca --bots --wait                    等待七个原生岗位就绪，绑定 ID 并安装技能
  factory group [--dry-run | --wait | --confirm <摘要>] [--foreground]   核对或建群，使用预览摘要将现有群的默认回复人改为 Coordinator
  factory intake --message <UUID> | --check                              Orca Coordinator 接待当前群内机主消息；--check 只核对绑定
  factory install orca --project-only                    只安装项目文件，跳过原生群聊同步
  factory update agents [orca|codex|dsh] [--dry-run] [--latest]  原地刷新已安装平台，省略目标时先全部预检再更新
                                                        可省略 agents，兼容 factory update [目标]
                                                        orca 可加 --team-name <名称> 或 --bot-prefix <前缀> 核对原生绑定
                                                        codex 可加 --activate 同时刷新原生插件缓存
                                                        --latest 临时使用 npmjs 新版，不替换全局 CLI，配合 --dry-run 只列计划，不联网
  factory bots --native                                  核对原生注册、ID 和暂停状态
  factory bots --offer [--agent dsh] [--dry-run]         从 Orca bot 聊天为新实例提议创建卡片
  factory workflow [--team <团队>]                      以 JSON 打印团队流程阶段与岗位机器人映射
  factory init [--runner <orca|codex|dsh>] [--team <团队>]   生成 .factory/config.json（不覆盖已有配置）
  factory docs init [--dry-run]                         补齐决策笔记目录和规则
  factory docs check [--base <SHA>]                     检查笔记、归档、引用与译本
  factory docs archive <主文路径> [--dry-run]           冻结整组已实现笔记
  factory context [查询词...]                           打印项目知识上下文
  factory add <id> <标题> <正文> [--after <id,id>] [--type feat|bug|doc|refactor] [--entry product|technical] [--kind software|skill|mcp|readme] [--require-human]
  factory spec template <type>                          查看需求模板
  factory spec show <id>                                查看当前规格、待答问题和 Issue
  factory spec answer <id> <questionId> <答案>          顺序答复，本轮全部答完后重新扫描
                                                        --require-human 强制人工确认本工单，不接受模型裁定
                                                        默认 software。skill 交付 <name>/SKILL.md，readme 交付 README.md
                                                        mcp 交付 JS/TS/Python 的 MCP 注册实现和带断言的离线测试
  factory status                                        以 JSON 打印工单状态
  factory [--state-dir <绝对路径>] storage status|migrate|backup\n  factory storage migrate [--include-worktrees]       核验后合并旧工作树状态\n  factory storage import-room <目录>                  导入历史派单摘要
  factory web [--all | --current] [--port <端口>]      本机只读看板，默认汇总所有已登记项目，--current 只看当前项目
                                                        默认端口 4317，0 自动分配
                                                        --lan --lan-address <私网 IPv4> --lan-cert <证书> --lan-key <私钥> --lan-password <口令文件>
                                                        显式开启只读局域网访问：仅监听所选私网 IPv4 网卡的 HTTPS，用户名 factory
  factory service install|start|stop|restart|status|logs|uninstall|port [web] [选项]
                                                        管理当前项目的 macOS 用户级后台看板，登录后自动恢复
                                                        --port <端口> 设置固定端口（下一次启动生效）；--lan 与 --lan-address/--lan-cert/--lan-key/--lan-password
                                                        factory service start 首次单独使用 web 时自动登记；logs 在本机查看日志
  factory advise <id>                                   估计待审候选需额外专家复核的概率，仅提供建议，不改变工单状态
                                                        requestedModel 为请求模型，model 为服务返回的模型标识
  factory approve <id> --head <完整提交> --reason <理由>    本机终端确认后进入合并队列，由 run 或 watch 集成复测
  factory reject <id> --head <完整提交> --reason <理由>     本机终端拒绝待审候选，保留记录
  factory pr open <id>                                  将 pr-ready 候选推送到 origin 的独立分支并新建或复用 GitHub PR
  factory pr sync <id>                                  核对 pr-open 结果，合并后需先同步本地基线
  factory retry <id>                                    重试 failed/held 工单
  factory bots                                          只读离线检查本机 Orca 机器人的身份与技能是否与安装记录一致
  factory planning run [--watch]                         启用流水线时，建 Issue 后等待人工授权
  factory scan                                           扫描人工就绪的 Issue
  factory pipeline status                                查看开发任务与租约
  factory pipeline retry|cancel <key> <fence>             核对现场后恢复或取消
  factory development run                                拉取并执行一批开发任务
  factory delivery scan                                  依据策略推进远端合并池
  factory start [--scheduler] [--roster <file>]          持续调度，可配置 --host --port --cert --key
  factory worker connect <url> --id <id> --token-file <file> [--once]
  factory knowledge read <index> <path>                  按需读取产品或技术资料
  factory run [--watch]                                 执行工单队列；存在 held/failed/needs-human 时退出码非零
  factory metrics [--all] [--hours 48 | --days 30]                          比较相邻两个窗口的阶段用量、耗时与失败次数
  factory retro [--write | --all]                               生成复盘；--write 写入文件
  factory help | -h | --help                            显示本帮助

默认使用 standard。团队定义位于 ${join(source, 'teams')}。
本地覆盖配置 .factory/local.json 会浅合并到 .factory/config.json 之上。`

class UsageError extends Error {}
const fail = msg => { throw new UsageError(msg) }

function parse(args, options = {}, { min = 0, max = Infinity } = {}) {
  let parsed
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true })
  } catch (err) {
    const m = /'([^']+)'/.exec(err.message)
    fail(err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? `未知选项 ${m ? m[1] : ''}`.trim()
      : err.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' ? `选项取值无效：${m ? m[1] : err.message}`
      : `参数错误：${err.message}`)
  }
  const n = parsed.positionals.length
  if (n < min) fail('缺少必需参数')
  if (n > max) fail(`多余的参数：${parsed.positionals.slice(max).join(' ')}`)
  return parsed
}

function checkTeam(name) {
  if (name === undefined) {
    const manifest = join(source, 'manifest.json')
    name = regularPath(manifest) ? readJson(manifest, '发行包清单').team : 'standard'
  }
  if (typeof name !== 'string' || !TEAM_RE.test(name)) fail(`团队名不合法：${name}（小写字母开头，最多 63 个小写字母、数字或连字符）`)
  return name
}

function regularPath(file, directory = false) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return false
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
    throw new Error(`拒绝链接或异常文件类型：${file}`)
  }
  return true
}

async function load(name) {
  const file = join(source, 'src', name)
  if (!existsSync(file)) throw new Error(`模块 src/${name} 尚未就绪（${file} 不存在）`)
  return import(pathToFileURL(file).href)
}

function readJson(file, label) {
  try { return JSON.parse(readFileSync(file, 'utf8')) }
  catch (err) { throw new Error(`${label} 解析失败（${file}）：${err.message}`) }
}

function loadConfig({ required = true, cwd = root } = {}) {
  regularPath(join(cwd, '.factory'), true)
  const file = join(cwd, '.factory', 'config.json')
  const hasConfig = regularPath(file)
  if (!hasConfig && required) throw new Error('未找到 .factory/config.json，请先运行 factory init')
  const config = hasConfig ? readJson(file, '配置文件') : {}
  const localFile = join(cwd, '.factory', 'local.json')
  const local = regularPath(localFile) ? readJson(localFile, '本地配置') : {}
  for (const [label, v] of [['配置文件', config], ['本地配置', local]])
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${label}必须是 JSON 对象`)
  if (Object.hasOwn(local,'pipelines') || (config.pipelines && ['issues','approval','merge','delivery',
    'protectedPaths','check','checkEnv','checkTimeoutMs','baseBranch'].some(k=>Object.hasOwn(local,k))))
    throw Error('本地配置不能启用流水线或覆盖运行门禁')
  const result = { ...config, ...local }
  result.docs = docPolicy(result)
  result.issues = issuePolicy(result)
  result.merge = mergePolicy(result)
  result.delivery = deliveryPolicy(result)
  if (result.delivery.autoMerge && (!deliveryPolicy(config).autoMerge ||
      JSON.stringify(mergePolicy(config)) !== JSON.stringify(result.merge) ||
      JSON.stringify(docPolicy(config)) !== JSON.stringify(result.docs) ||
      ['protectedPaths','check','checkEnv','checkTimeoutMs'].some(k=>JSON.stringify(config[k])!==JSON.stringify(result[k]))))
    throw Error('本地配置不能启用自动合并或改写自动合并门禁')
  if (deliveryPolicy(config).mode === 'pull-request') {
    if (result.delivery.mode !== 'pull-request') throw Error('本地配置不能取消项目的 PR 交付要求')
    if (result.baseBranch !== config.baseBranch) throw Error('本地配置不能更改项目的 PR 目标分支 baseBranch')
  }
  const record = installedOrca(cwd)
  if (record?.orcaTeam && record.teamName === checkTeam(result.team)) {
    // An installed instance never inherits unrelated legacy role assignments.
    result.orcaTeam = orcaTeam(record.orcaTeam)
    result.orcaBotIds = record.orcaBotIds
    delete result.orcaBots
  }
  return result
}

function loadTeam(name) {
  checkTeam(name)
  const dir = resolve(source, 'teams')
  const file = resolve(dir, `${name}.json`)
  if (!file.startsWith(dir + sep)) fail(`团队名不合法：${name}`)
  if (!existsSync(file)) throw new Error(`团队 ${name} 不存在（${file}）`)
  return withTechRole(readJson(file, '团队定义'))
}

function currentBranch() {
  try {
    // symbolic-ref also works before the first commit.
    return execFileSync('git', ['symbolic-ref', '--short', 'HEAD'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch { return 'main' }
}

const print = v => {
  if (v === undefined) return
  process.stdout.write((typeof v === 'string' ? v : JSON.stringify(v, null, 2)) + '\n')
}

function checkTarget(target, label) {
  if (!TARGETS.includes(target)) fail(`${label}不合法：${target}（可选 ${TARGETS.join('|')}）`)
  return target
}

const naming = { 'team-name': { type: 'string' }, 'bot-prefix': { type: 'string' } }
function explicitInstance(values, target) {
  const name = values['team-name'], prefix = values['bot-prefix']
  if (name === undefined && prefix === undefined) return undefined
  if (target !== 'orca') fail('--team-name 与 --bot-prefix 仅适用于 orca')
  return orcaTeam({ name, prefix })
}
function installedOrca(cwd = root) {
  const dir = join(cwd, '.factory', 'installs')
  if (!regularPath(dirname(dir), true) || !regularPath(dir, true)) return
  const file = join(dir, 'orca.json')
  if (!regularPath(file)) return
  const record = readJson(file, 'Orca 安装记录')
  if (record?.target !== 'orca' || record.version !== 1) throw new Error('Orca 安装记录无效')
  return record
}
function activeInstance(template) {
  const record = installedOrca()
  if (record?.teamName === template && record.orcaTeam !== undefined) return orcaTeam(record.orcaTeam)
}
async function waitForBots(team, instance) {
  const { inspectRoster } = await load('adapters/roster.mjs')
  let previous
  for (;;) {
    const report = inspectRoster(team, instance)
    if (report.ready) return report
    const pending = report.bots.filter(b => b.status !== 'ready')
    if (!pending.length || pending.some(b => b.status !== 'missing')) throw new Error('原生机器人名称重复、暂停或身份异常，请核对 factory bots --native')
    const names = pending.map(b => b.name).join('、')
    if (names !== previous) console.error('等待 Orca 注册 ' + names + '。Ctrl+C 可停止等待。')
    previous = names
    await delay(10000)
  }
}

async function syncGroup(record, dryRun, wait = false, confirm, foreground = false) {
  if (!record?.orcaTeam || !record.orcaBotIds) throw Error('请先注册七个原生机器人，并执行 factory install orca --bots --wait')
  const { inspectRoster } = await load('adapters/roster.mjs')
  const { ensureGroup } = await load('adapters/orca-groups.mjs')
  const { createGroupUI, waitForGroup, setCoordinatorUI } = await load('adapters/orca-group-ui.mjs')
  const verify = () => {
    const roster = inspectRoster(loadTeam(record.teamName), record.orcaTeam, record.orcaBotIds)
    if (!roster.ready) throw Error('七岗原生身份不匹配，请核对 factory bots --native')
    if (JSON.stringify(installedOrca()) !== JSON.stringify(record)) throw Error('建群期间项目安装已变更，请核对团队及绑定 ID 后重试')
    return roster.bots
  }
  const sync = preview => ensureGroup({
    name:orcaGroupName(record.orcaTeam), bots:verify(), dryRun:preview, confirm,
    setCoordinator: request => setCoordinatorUI({ ...request, foreground, beforeSubmit:() => { verify(); request.beforeSubmit() } }),
    create: request => createGroupUI({ ...request, foreground, beforeSubmit:verify })
  })
  return wait ? waitForGroup(sync) : sync(dryRun)
}

// target undefined builds every platform.
async function doBuild(team, out, target, instance) {
  const { build, targets } = await load('build.mjs')
  if (target === undefined) return build(source, out, team)
  if (!Object.hasOwn(targets, target)) throw new Error(`构建模块不支持平台 ${target}`)
  return build(source, out, team, { targets: { [target]: targets[target] }, orcaTeam: instance })
}

// A human decision can queue one previously checked candidate. It never merges
// directly. The engine rechecks the attempt, head and status under its own lock.
async function humanDecision(action, args) {
  const { values, positionals: [id] } = parse(args, {
    head: { type: 'string', multiple: true }, reason: { type: 'string', multiple: true }
  }, { min: 1, max: 1 })
  if (!TICKET_RE.test(id)) fail('工单 id 不合法')
  const head = values.head?.[0], reason = values.reason?.[0]?.trim()
  if (values.head?.length !== 1 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) fail('请用 --head 指定一个完整的候选提交')
  if (values.reason?.length !== 1 || !reason || reason.length > 2000 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(reason)) fail('请用 --reason 提供一条非空单行理由（最长 2000 个字符）')
  if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) throw Error('工厂工作进程无权执行人工审批')
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw Error('人工审批需要本机交互终端，无法通过管道确认')
  const { status, decide } = await load('engine.mjs')
  const item = status(root).find(ticket => ticket.id === id)
  if (item?.state !== 'needs-human' || item.head !== head) throw Error('工单未待审或候选已变更，请核对 factory status')
  const attempt = item.attempt
  const safe = value => JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
  const confirm = action + ' ' + id + ' ' + head.slice(0, 12)
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = await terminal.question([
      action === 'approve' ? '批准后候选将排队集成和复测' : '拒绝后工单终止',
      '工单 ' + id + ' · 第 ' + attempt + ' 次 · ' + safe(item.title),
      '候选 ' + head,
      '风险 ' + safe(item.merge.reasons),
      '理由 ' + safe(reason),
      '确认请输入 ' + confirm + '，其他输入取消\n> '
    ].join('\n'))
    if (answer !== confirm) throw Error('已取消，未更改工单')
  } finally { terminal.close() }
  const updated = await decide(root, id, action, { head, reason, attempt, config: loadConfig() })
  print({ id, attempt, head, state: updated.state })
}

const commands = {
  async advise(args) {
    const { positionals: [id] } = parse(args, {}, { min: 1, max: 1 })
    if (!TICKET_RE.test(id)) fail('工单 id 不合法')
    const { advise } = await load('engine.mjs')
    const result = await advise(root, loadConfig(), id)
    print(result)
    if (result.status === 'unavailable') {
      console.error(`${result.provider} 建议不可用，请核对 ${approvalKeyName(result.provider)}、模型及网络。工单仍需人工确认。`)
      process.exitCode = 1
    }
  },

  approve: args => humanDecision('approve', args),
  reject: args => humanDecision('reject', args),

  async build(args) {
    const { values, positionals } = parse(args, { ...naming, team: { type: 'string' }, out: { type: 'string' } }, { max: 1 })
    const target = positionals.length ? checkTarget(positionals[0], '构建目标') : undefined
    if (values.out !== undefined && !values.out.trim()) fail('输出目录不能为空')
    const team = checkTeam(values.team)
    print(await doBuild(team, resolve(root, values.out ?? 'dist'), target, explicitInstance(values, target)))
  },

  async install(args) {
    const { values, positionals } = parse(args, {
      'dry-run': { type: 'boolean', default: false },
      ...naming,
      wait: { type: 'boolean' },
      setup: { type: 'boolean' },
      activate: { type: 'boolean', default: false },
      approve: { type: 'string' },
      profile: { type: 'string' },
      'project-only': { type: 'boolean', default: false },
      bots: { type: 'boolean', default: false },
      takeover: { type: 'boolean', default: false },
      team: { type: 'string' },
    }, { min: 1, max: 1 })
    const target = checkTarget(positionals[0], '安装目标')
    if (values.activate && target === 'dsh') fail('DSH 默认注册插件，无需 --activate')
    if (values.approve !== undefined && (!values.activate || target !== 'orca' || !/^ap1-[0-9a-f]+$/.test(values.approve))) fail('--approve 需要 orca --activate 及有效指纹')
    if (target !== 'dsh' && values.profile !== undefined) fail('--profile 仅适用于 dsh')
    if (target === 'codex' && values['project-only']) fail('--project-only 仅适用于 dsh 和 orca')
    if (target === 'orca' && values['project-only'] && (values.bots || values.takeover || values.activate || values.wait)) fail('--project-only 不可与原生操作共用')
    if (values.profile !== undefined && values['project-only']) fail('--profile 不能与 --project-only 同时使用')
    if (values.bots && target !== 'orca') fail('--bots 仅适用于 orca')
    if (values.takeover && target !== 'orca') fail('--takeover 仅适用于 orca')
    if (values.setup && (target !== 'orca' || values.bots || values.wait || values.takeover || values['project-only'])) {
      fail('--setup 仅用于 orca，不可与 --bots、--wait、--takeover 或 --project-only 同用')
    }
    const named = explicitInstance(values, target)
    const installed = target === 'orca' ? installedOrca() : undefined
    const teamName = checkTeam(values.team ?? installed?.teamName)
    const bots = values.bots || values.takeover || (values.setup && !values['dry-run'])
    // Retain existing unscoped installations and explicitly supplied legacy mappings.
    const fresh = target === 'orca' && !installed && !named
    const defaults = fresh && !loadTeam(teamName).bots && (!bots || values.wait || values.setup || !loadConfig({required:false}).orcaBots)
    const instance = named ?? (defaults ? orcaTeam() : target === 'orca' ? activeInstance(teamName) : undefined)
    if (values.setup && !instance) fail('--setup 需要独立团队，请指定 --team-name')
    if (values.wait && (!bots || !instance || values['dry-run'] || values.takeover)) fail('--wait 仅用于已命名实例的 --bots，不可与 --dry-run 或 --takeover 共用')
    // Project bot bindings are read only for native bot installs; either file may be absent.
    const orcaBots = bots && !instance ? loadConfig({ required: false }).orcaBots : undefined
    const { install } = await load('install.mjs')
    const dryRun = values['dry-run']
    // Always build into a private temporary directory so no dist/ is touched.
    const out = mkdtempSync(join(tmpdir(), 'factory-install-'))
    try {
      await doBuild(teamName, out, target, instance)
      let nativeRoster
      if (values.wait || (values.setup && !dryRun)) {
        // Reject ownership and prefix conflicts before waiting on a human.
        install(root, join(out, target), target, { dryRun:true, teamName, orcaTeam:instance })
        const team = loadTeam(teamName)
        if (values.setup) {
          const { guideSetup } = await load('adapters/orca-setup.mjs')
          const { prepareBotUI } = await load('adapters/orca-bot-ui.mjs')
          const prior = [installed, ...(installed?.previousBindings ?? [])].find(item =>
            item?.orcaTeam?.name === instance.name && item.orcaTeam.prefix === instance.prefix)
          nativeRoster = await guideSetup(team, instance, { prepare:prepareBotUI, expectedIds:prior?.orcaBotIds })
        } else nativeRoster = await waitForBots(team, instance)
        if (JSON.stringify(installedOrca()) !== JSON.stringify(installed)) throw new Error('等待期间项目安装已变更，请核对后重试')
      }
      const plugin = target === 'dsh' && !values['project-only'] ? await load('adapters/dsh.mjs') : null
      // Validate bundle and profile before writing to the project or invoking a plugin manager.
      const preview = plugin?.installDsh({ directory: join(out, target), profile: values.profile, dryRun: true })
      if (target==='dsh' && !dryRun) {
        const { checkDshLinks } = await load('adapters/dsh-profile.mjs')
        const { dshPackageName } = await load('adapters/dsh.mjs')
        const plan = install(root, join(out,target),target,{dryRun:true,teamName})
        checkDshLinks(join(root, '.factory', 'tools', target), join(out, target), dshPackageName(teamName),
          {profile:preview?.profile,changing:plan.changed.some(f=>f.startsWith('.factory/tools/dsh/'))})
      }
      const result = install(root, join(out, target), target, {
        dryRun, teamName, orcaTeam: instance, nativeRoster, takeover: values.takeover,
        botsDir: bots ? join(homedir(), '.orca', 'bots') : undefined,
        ...(orcaBots === undefined ? {} : { orcaBots }),
      })
      const directory = join(root, '.factory', 'tools', target)
      if (plugin) {
        try { result.plugin = dryRun ? preview : plugin.installDsh({ directory, profile: values.profile }) }
        catch (err) { throw new Error('项目文件已安装，DSH 注册未确认。修复后可重试。' + err.message) }
      }
      if (values.activate) {
        const { activate } = await load('adapters/activate.mjs')
        result.activation = activate({root, target, teamName, approve: values.approve, dryRun})
      }
      if (instance) {
        if (values.setup && dryRun) {
          const { setupPlan } = await load('adapters/orca-setup.mjs')
          result.setup = setupPlan(loadTeam(teamName), instance)
        }
        const name = orcaGroupName(instance)
        if (dryRun || values['project-only']) result.group = { name, status:dryRun ? 'planned' : 'skipped' }
        else {
          const record = installedOrca()
          if (!record.orcaBotIds) result.group = {
            name, status:'pending', next:'factory install orca --setup',
            existing:'已有创建卡片或机器人时，核实后使用 factory install orca --bots --wait'
          }
          else {
            try { result.group = await syncGroup(record, false) }
            catch (error) {
              const next = error.next ?? (error.code === 'screen_locked' ? 'factory group --wait' : 'factory group')
              result.group = { name, status:'pending', reason:error.message, next }
              console.error('项目已安装，群聊未确认。' + error.message + ' 核对原生群后可运行 ' + next)
            }
          }
        }
      }
      if ((values.setup || values.wait) && result.group?.status === 'pending') process.exitCode = 1
      if (target === 'orca') result.panel = ['orca', 'plugin', 'install', directory]
      print(result)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  },

  async update(args) {
    const { values, positionals } = parse(args, {
      'dry-run': { type: 'boolean' }, latest: { type: 'boolean' }, activate: { type: 'boolean' },
      'team-name': { type: 'string', multiple: true }, 'bot-prefix': { type: 'string', multiple: true }
    }, { max: 2 })
    for (const key of ['team-name', 'bot-prefix']) {
      if (values[key]?.length > 1) fail('--' + key + ' 不可重复指定')
    }
    if (positionals[0] === 'agents') positionals.shift()
    if (positionals.length > 1) fail('多余的参数：' + positionals[1])
    const target = positionals.length ? checkTarget(positionals[0], '更新目标') : undefined
    const { update } = await load('update.mjs')
    print(update(root, source, {
      target, dryRun: values['dry-run'], latest: values.latest, activate: values.activate,
      teamName: values['team-name']?.[0], botPrefix: values['bot-prefix']?.[0]
    }))
  },

  async group(args) {
    const { values } = parse(args, { 'dry-run': { type:'boolean' }, wait: { type:'boolean' }, confirm:{type:'string'}, foreground:{type:'boolean'} }, { max:0 })
    if (values.foreground && (values.wait || values['dry-run'])) fail('--foreground 只能与立即建群或校准共用')
    if (values.wait && values['dry-run']) fail('group --wait 不可与 --dry-run 共用')
    if (values.confirm !== undefined && (!values.confirm || values.wait || values['dry-run']))
      fail('请先运行 factory group --dry-run，再单独使用 --confirm <摘要>')
    print(await syncGroup(installedOrca(), !!values['dry-run'], values.wait, values.confirm, values.foreground))
  },

  async intake(args) {
    const { values } = parse(args, { check:{type:'boolean'}, notice:{type:'string'}, message:{type:'string'} }, {max:0})
    const local = join(root,'.factory','local.json')
    const installed = loadConfig()
    // A separate daemon checkout is an explicit local operator choice. Never
    // accept the path from a message, a tracked config or a worker.
    const path = regularPath(local) && readJson(local,'本地配置').orcaIntakeRoot
    if (path && (typeof path!=='string' || !isAbsolute(path))) fail('orcaIntakeRoot 须为绝对路径')
    const cwd = path ? realpathSync(path) : root
    const config = path ? loadConfig({cwd}) : installed
    if (path && (installed.pipelines?.repository!==config.pipelines?.repository ||
        installed.pipelines?.provider!==config.pipelines?.provider || installed.team!==config.team ||
        !ORCA_ROLES.every(role=>installed.orcaBotIds?.[role] && installed.orcaBotIds[role]===config.orcaBotIds?.[role])))
      fail('需求服务的项目或原生岗位绑定不一致')
    const { intake } = await load('adapters/orca-intake.mjs')
    const result=intake(cwd,config,loadTeam(checkTeam(config.team)),values)
    print(JSON.stringify(result,null,2).replaceAll('@','＠'))
  },

  async workflow(args) {
    const { values } = parse(args, { ...naming, team: { type: 'string' } }, { max: 0 })
    const teamName = checkTeam(values.team ?? installedOrca()?.teamName)
    const instance = explicitInstance(values, 'orca') ?? activeInstance(teamName)
    const team = loadTeam(teamName)
    const { WORKFLOW } = await load('contract.mjs')
    print({ team: teamName, stages: WORKFLOW, bots: botMap(team, undefined, instance), orcaTeam: instance, orcaGroup: instance && orcaGroupName(instance) })
  },

  async init(args) {
    const { values } = parse(args, {
      runner: { type: 'string', default: 'codex' }, team: { type: 'string' }
    }, { max: 0 })
    if (!RUNNERS.includes(values.runner)) fail(`运行器不合法：${values.runner}（可选 ${RUNNERS.join('|')}）`)
    const team = checkTeam(values.team)
    const dir = join(root, '.factory')
    const file = join(dir, 'config.json')
    const gi = join(root, '.gitignore')
    // Check all paths first, even if an existing configuration would be retained.
    const hasDir = regularPath(dir, true)
    const hasFile = regularPath(file)
    regularPath(join(dir, 'local.json'))
    const text = regularPath(gi) ? readFileSync(gi, 'utf8') : ''
    if (hasFile) {
      console.log('已存在 .factory/config.json，未覆盖。')
    } else {
      loadTeam(team)
      const config = {
        team, runner: values.runner, baseBranch: currentBranch(), concurrency: 2, maxRepairs: 1,
        check: ['npm', 'test'], protectedPaths: ['.github/', '.env*'], knowledge: [], docs: docPolicy(), merge: mergePolicy(), issues: issuePolicy(),
      }
      if (!hasDir) mkdirSync(dir)
      regularPath(dir, true)
      writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' })
      console.log('已生成 .factory/config.json。工单通过规格检查后将用 gh 在 origin 创建 Issue，离线项目请先设置 issues.provider 为 none。')
    }
    const lines = new Set(text.split(/\r?\n/).map(s => s.trim()))
    const missing = ['.factory/state/', '.factory/local.json'].filter(e => !lines.has(e) && !lines.has('/' + e))
    if (missing.length) {
      appendFileSync(gi, (text && !text.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n', {
        flag: constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW
      })
      console.log(`已在 .gitignore 中添加：${missing.join('、')}`)
    }
    console.log('请先提交 .factory/config.json 与 .gitignore，再运行 factory run。')
  },

  async docs(args) {
    const operation = args[0]
    if (!['init','check','archive'].includes(operation)) fail('用法：factory docs check | init | archive')
    const count = operation === 'archive' ? 1 : 0
    const {positionals,values} = parse(args.slice(1),operation === 'check'
      ? {base:{type:'string'}} : {'dry-run':{type:'boolean'}},{min:count,max:count})
    const policy = loadConfig({ required: false }).docs
    const dryRun = values['dry-run'] ?? false
    if (operation === 'init') {
      const {initNotes} = await load('notes-init.mjs')
      return print({policy,dryRun,...initNotes(root,policy,{dryRun})})
    }
    if (operation === 'archive') {
      if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) fail('归档需由操作者执行')
      const {archiveNote} = await load('note-archive.mjs')
      return print(archiveNote(root,policy,positionals[0],{dryRun}))
    }
    const {checkGovernance} = await load('docs-governance.mjs')
    const report = checkGovernance(root,policy,{base:values.base})
    print({ policy, ...report })
    if (!report.ok) process.exitCode = 1
  },

  async context(args) {
    const { positionals } = parse(args)
    const config = loadConfig()
    const { knowledge } = await load('knowledge.mjs')
    print(knowledge(root, config, positionals.join(' '),{disclosure:config.pipelines?'progressive':undefined}))
  },

  async knowledge(args) {
    const {positionals:[action,index,file]} = parse(args,{}, {min:3,max:3})
    if (action!=='read') fail('factory knowledge read <index> <path>')
    const {readKnowledge} = await load('knowledge.mjs')
    print(readKnowledge(root,loadConfig(),index,file))
    telemetry.record({pipeline:'development',stage:'knowledge',ok:true})
  },

  async spec(args) {
    const {positionals} = parse(args,{}, {min:2,max:4})
    const [action,id,questionId,value] = positionals
    if (action === 'template' && positionals.length === 2) return print(specTemplate(id))
    const {status,answerSpec} = await load('engine.mjs')
    if (action === 'show' && positionals.length === 2) {
      const item = status(root).find(row=>row.id === id)
      if (!item) fail('找不到工单')
      const {type,entry,state,planning,issue} = item
      return print({id,type,entry,state,...planning,issue})
    }
    if (action === 'answer' && positionals.length === 4) {
      const {state} = answerSpec(root,id,questionId,value)
      return print({id,state})
    }
    fail('用法：factory spec template <type> | show <id> | answer <id> <questionId> <答案>')
  },

  async add(args) {
    const { values, positionals } = parse(args, { after: { type: 'string' }, type: { type:'string' }, entry: {type:'string'}, kind: { type: 'string' }, 'require-human': { type: 'boolean' } }, { min: 3, max: 3 })
    const [id, title, body] = positionals
    if (!TICKET_RE.test(id)) fail(`工单 id 不合法：${id}`)
    if (!title.trim()) fail('标题不能为空')
    const dependsOn = values.after === undefined ? [] : values.after.split(',').map(s => s.trim()).filter(Boolean)
    for (const d of dependsOn) if (!TICKET_RE.test(d)) fail(`依赖工单 id 不合法：${d}`)
    if (dependsOn.includes(id)) fail('工单不能依赖自身')
    const { enqueue } = await load('engine.mjs')
    const { acceptance, ticketKind } = await load('productivity.mjs')
    let kind
    try { kind = ticketKind(values.kind) } catch (error) { fail(error.message) }
    const ticket = enqueue(root, { id, title, body, dependsOn, kind, type:values.type, entry:values.entry, needsHuman: !!values['require-human'] })
    if (ticket.kind !== 'software') console.error(acceptance[ticket.kind])
    print(ticket)
  },

  async status(args) {
    parse(args, {}, { max: 0 })
    const { status } = await load('engine.mjs')
    print(status(root).map(summary))
  },

  async web(args) {
    const { values } = parse(args, { all: { type: 'boolean' }, current: { type: 'boolean' },
      port: { type: 'string', default: '4317' },
      lan: { type: 'boolean', default: false }, 'lan-address': { type: 'string' }, 'lan-cert': { type: 'string' },
      'lan-key': { type: 'string' }, 'lan-password': { type: 'string' } }, { max: 0 })
    if (values.current && values.all) fail('--current 和 --all 不能同时使用')
    if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) fail('端口必须为 0 到 65535 之间的整数')
    const lanParts = ['lan-address', 'lan-cert', 'lan-key', 'lan-password'].map(k => values[k])
    const lan = values.lan ? {
      address: values['lan-address'], cert: values['lan-cert'], key: values['lan-key'], passwordFile: values['lan-password']
    } : undefined
    if (!values.lan && lanParts.some(v => v !== undefined)) fail('--lan-address、--lan-cert、--lan-key、--lan-password 需要与 --lan 一起使用')
    if (values.lan && lanParts.some(v => !v)) fail('--lan 需要同时提供 --lan-address、--lan-cert、--lan-key、--lan-password')
    const { serve } = await load('web.mjs')
    const server = await serve(root, values.current ? loadConfig() : {}, { port: Number(values.port), all: !values.current, lan })
    onInterrupt = () => server.close()
    if (lan) {
      print(`只读看板 https://${server.address().address}:${server.address().port}/  用户名 factory，按 Ctrl+C 关闭`)
    } else {
      print(`只读看板 http://127.0.0.1:${server.address().port}/  按 Ctrl+C 关闭`)
    }
  },

  async service(args) {
    if (args.includes('-h') || args.includes('--help')) { console.log(HELP); return }
    const [action, ...rest] = args
    const service = rest[0] === 'web' ? 'web' : rest[0] === undefined ? undefined : rest[0]
    const optionArgs = rest[0] === 'web' ? rest.slice(1) : rest
    if (!['install', 'start', 'stop', 'restart', 'status', 'logs', 'uninstall', 'port'].includes(action)) {
      fail('用法：factory service install|start|stop|restart|status|logs|uninstall|port [web] [选项]')
    }
    if (service !== undefined && service !== 'web') fail(`暂不支持的服务：${service}（当前仅支持 web）`)
    if (service === undefined && action !== 'install') fail('请指定服务名：factory service ' + action + ' web')
    const { values } = parse(optionArgs, {
      port: { type: 'string' }, lan: { type: 'boolean', default: false },
      'lan-address': { type: 'string' }, 'lan-cert': { type: 'string' }, 'lan-key': { type: 'string' }, 'lan-password': { type: 'string' },
      lines: { type: 'string' }
    }, { max: 0 })
    const lanParts = ['lan-address', 'lan-cert', 'lan-key', 'lan-password'].map(k => values[k])
    if (!values.lan && lanParts.some(v => v !== undefined)) fail('--lan-address、--lan-cert、--lan-key、--lan-password 需要与 --lan 一起使用')
    if (values.lan && action !== 'install' && action !== 'start') fail('--lan 仅用于 install 或 start')
    if (values.lan && lanParts.some(v => !v)) fail('--lan 需要同时提供 --lan-address、--lan-cert、--lan-key、--lan-password')
    const lan = values.lan ? {
      address: values['lan-address'], certFile: values['lan-cert'], keyFile: values['lan-key'], passwordFile: values['lan-password']
    } : undefined
    if (values.port !== undefined && action !== 'install' && action !== 'start' && action !== 'port') fail('--port 仅用于 install、start 或 port')
    if (values.lines !== undefined && action !== 'logs') fail('--lines 仅用于 logs')
    const port = values.port === undefined ? undefined : Number(values.port)
    if (values.port !== undefined && !/^\d+$/.test(values.port)) fail('端口必须为 1 到 65535 之间的整数')
    const lines = values.lines === undefined ? undefined : Number(values.lines)
    if (values.lines !== undefined && (!/^\d+$/.test(values.lines) || lines > 1000)) fail('--lines 必须为 0 到 1000 之间的整数')
    const { createServiceManager } = await load('service.mjs')
    const { validateLanConfig } = await load('web-lan.mjs')
    const manager = createServiceManager()
    try {
      if (action === 'install') {
        if (lan) {
          // install only preflights the LAN files; it never starts the service.
          validateLanConfig({ address: lan.address, cert: lan.certFile, key: lan.keyFile, passwordFile: lan.passwordFile })
          print('局域网配置预检通过。')
        }
        if (!lan && values.port === undefined && Object.keys(loadConfig({ required: false })).length === 0) {
          console.error('项目未启用 pipelines，仅管理只读看板服务；单队列工单仍用 factory run 处理。')
        }
        print(await manager.install(root, { port, lan }))
      } else if (action === 'start') {
        if (lan) validateLanConfig({ address: lan.address, cert: lan.certFile, key: lan.keyFile, passwordFile: lan.passwordFile })
        const entry = join(source, 'bin', 'factory.mjs')
        print(await manager.start(root, { port, lan, node: process.execPath, cli: entry }))
      } else if (action === 'stop') {
        print(await manager.stop(root))
      } else if (action === 'restart') {
        if (lan) validateLanConfig({ address: lan.address, cert: lan.certFile, key: lan.keyFile, passwordFile: lan.passwordFile })
        print(await manager.restart(root, { lan, node: process.execPath, cli: join(source, 'bin', 'factory.mjs') }))
      } else if (action === 'status') {
        print(await manager.status(root))
      } else if (action === 'logs') {
        print(await manager.logs(root, { lines }))
      } else if (action === 'uninstall') {
        print(await manager.uninstall(root))
      } else if (action === 'port') {
        if (values.port === undefined || port < 1 || port > 65535) fail('factory service port web --port <1-65535>')
        print(await manager.setPort(root, port))
      }
    } catch (error) {
      if (error?.code === 'conflict' || error?.code === 'start-failed' || error?.code === 'listen-failed' || error?.code === 'unsupported') {
        console.error('错误：' + error.message)
        process.exitCode = 1
        return
      }
      throw error
    }
  },

  async pr(args) {
    const { positionals: [action, id] } = parse(args, {}, { min: 2, max: 2 })
    if (!['open','sync'].includes(action) || !TICKET_RE.test(id)) fail('用法：factory pr open|sync <id>')
    if ('FACTORY_WORKER' in process.env || 'FACTORY_ROLE' in process.env) throw Error('工厂工作进程无权交付 PR')
    const config = loadConfig()
    if (config.delivery.mode !== 'pull-request') throw Error('请先配置 delivery.mode 为 pull-request')
    const { deliver } = await load('engine.mjs')
    const { githubPR } = await load('pull-request.mjs')
    let updated = deliver(root, config, id, action, githubPR)
    if (action === 'open' && updated.state === 'pr-open' && config.delivery.autoMerge && !updated.merge.decision) {
      try { updated = deliver(root, loadConfig(), id, 'auto-merge', tryAutoMerge) }
      catch { console.error('PR 已打开，自动合并预检未通过，请核对候选和当前基线') }
    }
    print({ id, state: updated.state, head: updated.head, pr: updated.pr, autoMerge: updated.autoMerge })
  },

  async retry(args) {
    const { positionals } = parse(args, {}, { min: 1, max: 1 })
    if (!TICKET_RE.test(positionals[0])) fail(`工单 id 不合法：${positionals[0]}`)
    const { retry } = await load('engine.mjs')
    print(summary(retry(root, positionals[0])))
  },

  async planning(args) {
    if (args[0]!=='run' || !loadConfig().pipelines) fail('factory planning run 需要项目启用 pipelines')
    return commands.run(args.slice(1))
  },

  async run(args) {
    const { values } = parse(args, { watch: { type: 'boolean', default: false } }, { max: 0 })
    const config = loadConfig()
    const teamName = checkTeam(config.team)
    const team = loadTeam(teamName)
    if (config.pipelines) (await load('pipeline-cli.mjs')).trustedProject(root,config)
    const [{ run }, { createInvoker }, { knowledge }] =
      await Promise.all([load('engine.mjs'), load('invoke.mjs'), load('knowledge.mjs')])
    // Validate before claiming work and build every prompt from the same checked read.
    const lookup = {strict:true,disclosure:config.pipelines?'progressive':undefined}
    const context = query => knowledge(root,config,query,lookup)
    context('')
    if ([config.runner, ...Object.values(config.runners ?? {})].includes('orca')) {
      const { roomSeat } = await load('orca.mjs')
      const ids = config.orcaBotIds
      if (!ids) throw new Error('团队尚未绑定原生 ID，工单未领取。请执行 factory install orca --bots --wait')
      try { roomSeat(config, team, 'coordinator') } catch (error) { throw Error('工单未领取。' + error.message) }
    }
    const invoke = createInvoker(root, config, team, (ticket, task) => {
      const query = ticket.title + ' ' + ticket.body
      if (!task.phase) return context(query)
      const preferred = task.role === 'tech' ? 'architecture' : 'product'
      const knowledgeSources = Array.isArray(config.knowledge) ? [...config.knowledge].sort((a,b) =>
        Number(b?.kind === preferred) - Number(a?.kind === preferred)) : config.knowledge
      const details = task.phase === 'tech' ? JSON.parse(task.spec).goal : task.answers.at(-1)?.answer
      const search = [ticket.title.slice(0,24),String(details ?? '').slice(0,80),ticket.body].join(' ')
      return knowledge(root,{...config,knowledge:knowledgeSources},search,lookup)
    })
    const ctrl = new AbortController()
    onInterrupt = signal => {
      if (ctrl.signal.aborted) {
        if (signal === 'SIGINT') { console.error('\n再次中断，立即退出。'); process.exit(130) }
        return
      }
      process.exitCode = signal === 'SIGTERM' ? 143 : 130
      console.error('\n收到中断信号，正在停止（再按一次 Ctrl+C 强制退出）…')
      ctrl.abort()
    }
    const onPlanning = async item => {
      if (!item.origin || item.origin.adapter !== 'orca') return
      const { notifyRoom } = await load('adapters/orca-intake.mjs')
      notifyRoom(root,loadConfig(),team,item,ctrl.signal)
    }
    const tickets = await run(root, {...config,telemetry}, invoke, { watch: values.watch, signal: ctrl.signal, readConfig: loadConfig, autoMerge: tryAutoMerge, onPlanning })
    print(tickets.map(summary))
    if (ctrl.signal.aborted) return
    for (const {id,state} of tickets) {
      if (state === 'needs-clarification') console.error('待澄清，请执行 factory spec show ' + id)
      if (state === 'pr-ready') console.error('待交付，请执行 factory pr open ' + id)
      if (state === 'pr-open') console.error('PR 处理后请同步本地基线并执行 factory pr sync ' + id)
    }
    for (const state of ['held', 'failed', 'needs-human', 'needs-clarification', 'rejected']) {
      const ids = tickets.filter(item => item.state === state).map(item => item.id)
      if (!ids.length) continue
      console.error(`${state} 工单（${ids.length}）：${ids.join(', ')}`)
      if (state !== 'rejected') process.exitCode = 1
    }
  },

  async bots(args) {
    const { values } = parse(args, {
      native: { type: 'boolean' }, offer: { type: 'boolean' },
      agent: { type: 'string' }, 'dry-run': { type: 'boolean' }
    }, { max: 0 })
    if (values.native && values.offer) fail('--native 和 --offer 不能同时使用')
    if (!values.offer && (values['dry-run'] || values.agent !== undefined)) fail('--agent 与 --dry-run 仅用于 --offer')
    if (values.native || values.offer) {
      const installed = installedOrca()
      if (!installed?.orcaTeam) fail('先用 factory install orca --team-name <名称> 安装独立实例')
      const team = loadTeam(installed.teamName)
      const { offerRoster, inspectRoster } = await load('adapters/roster.mjs')
      const report = values.offer ? offerRoster(team, installed.orcaTeam, {agent:values.agent, dryRun:!!values['dry-run'], expectedIds:installed.orcaBotIds})
        : inspectRoster(team, installed.orcaTeam, installed.orcaBotIds)
      print(report)
      if (values.native && !report.ready) process.exitCode = 1
      return
    }
    const { checkBots } = await load('install.mjs')
    const report = checkBots(root, join(homedir(), '.orca', 'bots'))
    print(report)
    if (!report.ok) process.exitCode = 1
  },

  async storage(args) {
    const {values,positionals:[action,input]} = parse(args,{'include-worktrees':{type:'boolean'}},{min:1,max:2})
    if (values['include-worktrees'] && action !== 'migrate') fail('--include-worktrees 仅用于迁移')
    if (!['status','backup','migrate','import-room'].includes(action) || (action === 'import-room') !== !!input)
      fail('用法 factory storage status|migrate|backup 或 factory storage import-room <目录>')
    const {administer} = await load('storage-admin.mjs')
    print(administer(root,action,input,values['include-worktrees']))
  },

  async metrics(args) {
    const {values} = parse(args,{hours:{type:'string'},days:{type:'string'},all:{type:'boolean'}},{max:0})
    if (values.hours !== undefined && values.days !== undefined) fail('--hours 和 --days 不能同时指定')
    const units = values.days !== undefined ? 'days' : 'hours'
    const amount = values[units] ?? '48'
    if (!/^[1-9]\d{0,3}$/.test(amount)) fail('--'+units+' 需要 1 至 9999 的整数')
    const options = {hours:Number(amount)*(units === 'days' ? 24 : 1),now:Date.now()}
    const {metricsForProjects} = await load('metrics.mjs')
    const {roomActivity,summarizeActivity} = await load('activity.mjs')
    const {storage,projects,readTickets} = await load('storage.mjs')
    const stores = values.all ? projects(root) : [storage(root)].filter(s=>s.id || s.provider === 'files')
    const data = stores.map(store=>({store,tickets:readTickets(store)}))
    print({...metricsForProjects(data,options),projects:data.length,
      roomStats:summarizeActivity(stores.flatMap(roomActivity),options)})
  },

  async retro(args) {
    const { values } = parse(args, { all:{type:'boolean'}, write: { type: 'boolean', default: false } }, { max: 0 })
    const {retro,retroProject} = await load('retro.mjs')
    if (values.all) {
      if (values.write) fail('跨项目复盘不允许写入当前仓库')
      const {projects,readTickets} = await load('storage.mjs')
      const {activityStats} = await load('activity.mjs')
      const stores = projects(root)
      print('# 跨项目复盘 · '+stores.length+' 个项目')
      for (const store of stores) {
        const room = activityStats(store).current
        print('\n## '+store.name.replace(/[^\p{Letter}\p{Number}_.-]/gu,'_')+' · '+store.id.slice(0,8))
        print('近 48 小时群派单 '+room.samples+'，已答复 '+room.answered+'，失败 '+room.failures+'，未知 '+room.unknown)
        print(retroProject(store,readTickets(store)))
      }
      return
    }
    const {status} = await load('engine.mjs')
    print(retro(root, status(root), { write: values.write }))
  },
}

let onInterrupt = signal => { console.error('\n已中断。'); process.exit(signal === 'SIGTERM' ? 143 : 130) }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => onInterrupt(signal))

async function main(argv) {
  const end = argv.indexOf('--')
  const flags = argv.slice(0,end < 0 ? argv.length : end)
  const index = flags.findIndex(arg=>arg === '--state-dir' || arg.startsWith('--state-dir='))
  if (index >= 0) {
    const separate = flags[index] === '--state-dir'
    const value = separate ? flags[index+1] : flags[index].slice('--state-dir='.length)
    if (!value || !isAbsolute(value)) fail('--state-dir 需要绝对路径')
    process.env.FACTORY_HOME = value
    argv.splice(index,separate ? 2 : 1)
  }
  const [cmd, ...rest] = argv
  if (!cmd || ['help', '-h', '--help'].includes(cmd)) { console.log(HELP); return }
  if (['pipeline','start','scan','worker','delivery','development'].includes(cmd)) {
    if (rest.includes('--help') || rest.includes('-h')) return print(HELP)
    const ctrl = new AbortController()
    onInterrupt = ()=>ctrl.abort()
    const {pipelineCommand} = await load('pipeline-cli.mjs')
    return pipelineCommand(cmd,rest,{root,loadConfig,loadTeam,signal:ctrl.signal,telemetry,print})
  }
  if (!Object.hasOwn(commands, cmd)) fail(`未知命令：${cmd}`)
  if (rest.includes('-h') || rest.includes('--help')) { console.log(HELP); return }
  await commands[cmd](rest)
}

main(process.argv.slice(2)).finally(()=>telemetry.flush()).catch(err => {
  if (err instanceof UsageError) {
    console.error(`错误：${err.message}\n运行 factory help 查看用法。`)
    process.exitCode = 2
  } else {
    console.error(`错误：${err?.message ?? err}`)
    process.exitCode = 1
  }
})
