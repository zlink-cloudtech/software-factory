import { ensure } from '../core/errors.mjs'
import { roleNames } from '../core/models.mjs'

const helpOption = ['-h, --help', '显示帮助']
const jsonOption = ['--json', '以 JSON 输出命令结果']
const dryRunOption = ['--dry-run', '预演变更']

const commands = {
  install: { target: 'dsh', description: '为 DSH Web 链接并登记本包', options: [dryRunOption] },
  uninstall: { target: 'dsh', description: '从 DSH Web 移除本包的链接与登记', options: [dryRunOption] },
  config: {
    description: '查看或修改当前用户的岗位模型，KEY 为 roles.<role>.model',
    operands: '[ACTION] [KEY] [MODEL]',
    arguments: [
      ['<role>', roleNames.join('、')],
      ['show [--agent dsh]', '查看全局配置或 DSH Web 的预计选择'],
      ['get KEY', '查看全局值'],
      ['set KEY MODEL', '设置全局值 provider_name/model_name'],
      ['unset KEY', '清除全局值']
    ]
  },
  doctor: { description: '检查安装与开始新运行的条件' },
  status: { description: '查看最近一次运行及其与当前现场的一致性' },
  history: {
    description: '查看最近 100 条阶段事件',
    operands: '[RUN_ID]',
    arguments: [['RUN_ID', '按运行 ID 筛选事件']]
  },
  metrics: { description: '查看当前工作树的累计指标与耗时' },
  context: { description: '列出本地文档入口与资料缺口' },
  docs: { target: 'check', description: '校验工厂自带的双语手册' },
  help: {
    description: '显示指定命令的用法与选项',
    operands: '[COMMAND [SUBCOMMAND]]',
    arguments: [
      ['COMMAND', '要查看的命令，省略时显示总览'],
      ['SUBCOMMAND', '可选的子命令或目标，例如 docs check 中的 check']
    ]
  }
}

function section(heading, rows) {
  const width = Math.max(...rows.map(([name]) => name.length))
  return [heading, ...rows.map(([name, description]) => `  ${name.padEnd(width)}  ${description}`), '']
}

export function help([name, target, ...extra] = []) {
  if (name === undefined) {
    return [
      'Usage: factory [GLOBAL_OPTIONS] <COMMAND> [OPTIONS]',
      '',
      '在项目根目录启动 dsh web，选择 Factory 预设，用自然语言提出需求。',
      '',
      ...section('GLOBAL_OPTIONS:', [
        helpOption,
        ['-v, --version', '显示 Factory 版本'],
        jsonOption
      ]),
      ...section('COMMAND:', Object.entries(commands).map(([command, { description }]) => [command, description])),
      '本地查询请在项目根目录运行。',
      '运行 factory help <COMMAND> 查看命令详情。'
    ].join('\n')
  }

  ensure(Object.hasOwn(commands, name))
  const command = commands[name]
  ensure(extra.length === 0 && (target === undefined || target === command.target ||
    (name === 'config' && ['show', 'get', 'set', 'unset'].includes(target))))

  const usage = ['factory', name, command.target, command.operands, '[OPTIONS]'].filter(Boolean).join(' ')
  const options = [helpOption, ...(command.options ?? [])]
  if (name !== 'help') options.push(jsonOption)
  return [
    'Usage: ' + usage,
    '',
    command.description + '。',
    '',
    ...(command.arguments ? section('ARGUMENTS:', command.arguments) : []),
    ...section('OPTIONS:', options)
  ].join('\n').trimEnd()
}
