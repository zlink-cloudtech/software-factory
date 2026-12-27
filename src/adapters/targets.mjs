// One entry per built-in distribution. Renderers and project projections are
// pure plans. The builder and installer retain all filesystem ownership checks.
import { WORKFLOW, permissionFor } from '../contract.mjs';
import { skillGuide } from '../shared-skills.mjs';

// JSON strings are valid YAML double-quoted scalars.
export const yamlString = (value) => JSON.stringify(String(value));

function tomlEscapeChar(ch) {
  const code = ch.codePointAt(0);
  if (ch === '\\') return '\\\\';
  if (ch === '"') return '\\"';
  if (ch === '\n') return '\\n';
  if (ch === '\t') return '\\t';
  if (ch === '\r') return '\\r';
  if (code < 0x20 || code === 0x7f) return `\\u${code.toString(16).padStart(4, '0')}`;
  return ch;
}

// TOML basic string. Non-ASCII text (e.g. Chinese) is kept as-is: TOML is UTF-8.
function tomlString(value) {
  let s = '';
  for (const ch of String(value)) s += tomlEscapeChar(ch);
  return `"${s}"`;
}

// Multi-line basic string; escaping every quote and control character keeps
// the value identical to the input. Newlines stay real line breaks; CR is
// normalized to LF as TOML parsers would do with a raw CR.
function tomlMultiline(value) {
  let s = '';
  for (const ch of String(value).replace(/\r\n?/g, '\n')) {
    if (ch === '\n') s += '\n';
    else if (ch === '\t') s += '\t';
    else s += tomlEscapeChar(ch);
  }
  return `"""\n${s}"""`;
}

export function cliUsage(ctx) {
  const cli = 'factory';
  const adapter = Object.hasOwn(adapters, ctx.target) ? adapters[ctx.target] : adapters.codex;
  const runner = adapter.defaultRunner;
  return [
    'Run every command from the target project root (the current working directory).',
    'This plugin uses the shared `factory` CLI. Check that `factory help` works in this terminal.',
    'Select one runner when creating the project configuration. Existing configuration is preserved.',
    ...(adapter.notes ?? []),
    '',
    '```sh',
    `${cli} init --runner ${runner} --team ${ctx.team.id}        # or --runner ${adapter.alternative}`,
    ...(adapter.nativeInit?.(cli, ctx.team.id) ?? []),
    `${cli} add <id> <title> <body> [--kind software|skill|mcp|readme]  # queue a work item`,
    `${cli} update [--dry-run]           # refresh installed targets`,
    `${cli} status                      # show work items and their stage`,
    `${cli} run [--watch]               # advance items through the roles`,
    `${cli} web [--port <port>]         # local read-only board (default 4317, 0 = auto)`,
    `${cli} retry <id>                  # re-run a failed or rejected item`,
    `${cli} context <query>             # search project context for agents`,
    `${cli} retro [--write]             # print a retrospective. --write saves it`,
    '```',
  ].join('\n');
}

const allRoles = ({ team }) => [team.coordinator, ...team.roles];
const cell = value => String(value).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');

export function rolesTable(ctx) {
  return [
    '| Role | Bot | Permission | Responsibility |',
    '| --- | --- | --- | --- |',
    ...allRoles(ctx).map(r => `| \`${r.name}\` | ${cell(ctx.team.bots[r.name] ?? '—')} | ${permissionFor(r.name)} | ${cell(r.description)} |`),
  ].join('\n');
}

export function workflowTable() {
  return [
    '| Stage | Role | Output | Next |',
    '| --- | --- | --- | --- |',
    ...WORKFLOW.map(s => `| ${s.id} | ${s.role ?? 'engine'} | ${cell(s.output)} | ${cell(s.next)} |`),
  ].join('\n');
}

export function renderCodexAgent(ctx, role) {
  const sandbox = permissionFor(role.name);
  const instructions = [
    `You are the ${role.name} agent of the ${ctx.team.name} software factory.`,
    ctx.team.description,
    '',
    roleInstructions(ctx, role),
    '',
    'Work only inside the current project and only on the assigned work item.',
  ].join('\n');
  return [
    `name = ${tomlString(`${ctx.team.id}-${role.name}`)}`,
    `description = ${tomlString(role.description)}`,
    `sandbox_mode = ${tomlString(sandbox)}`,
    `developer_instructions = ${tomlMultiline(`${instructions}\n`)}`,
    '',
  ].join('\n');
}

function roleInstructions(ctx, role) {
  const stage = WORKFLOW.find(s => s.role === role.name);
  const handoff = stage
    ? [stage.output, stage.next, '只执行当前岗位，不转派、不自行提交或合并。交接、提交及重试由工厂引擎控制。']
    : ['此岗位仅供手动使用。涉及项目写入的队列命令交由获授权的操作员执行。'];
  return [
    role.prompt,
    skillGuide(ctx),
    '',
    `工作树权限 \`${permissionFor(role.name)}\`。`,
    ...handoff,
  ].join('\n');
}

export function renderBotSoul(ctx, role) {
  return [
    `# ${ctx.team.name} · ${role.name}`,
    '',
    role.description,
    '',
    '仅在本次分配到此岗位时执行下列职责。以当前工单、指定工作树和授权范围为准，不沿用其他会话的任务。',
    '收到带 FACTORY_RESULT_ 标记的原生派单时，按原消息要求向调度器回传一次最终结果。不要自行启动新流水线。',
    '',
    roleInstructions(ctx, role),
    '',
  ].join('\n');
}

function roleSkillName(ctx, role) {
  return [ctx.team.id, ...(ctx.target === 'dsh' ? ['dsh'] : []), role.name].join('-');
}

export function renderBotSkill(ctx, role) {
  return [
    '---',
    `name: ${roleSkillName(ctx, role)}`,
    `description: ${yamlString(role.description)}`,
    '---',
    '',
    `# ${ctx.team.name} · ${role.name}`,
    '',
    ...(ctx.target === 'dsh' ? ['沿用当前用户的 DSH 默认模型。', ''] : []),
    roleInstructions(ctx, role),
    '',
    ...(role.name === 'coordinator' ? [
      '## 操作员参考',
      '',
      '遇到 \`held\` 或 \`failed\` 时先核实证据和原因，由人决定是否重试。不要重复派单。',
      '',
      rolesTable(ctx),
      '',
      workflowTable(),
      '',
      cliUsage(ctx),
      '',
    ] : []),
  ].join('\n');
}

export function renderCoordinatorSkill(ctx) {
  return renderBotSkill(ctx, ctx.team.coordinator);
}

export function renderOrcaYaml(ctx) {
  return [
    '# Generated by software-factory. Rebuild to update.',
    '# 新项目可先用 init --runner codex 或 init --runner dsh。原生 --runner orca 需要已注册机器人及 Orca 终端。',
    `name: ${yamlString(ctx.team.id)}`,
    `description: ${yamlString(ctx.team.description)}`,
    'scripts:',
    `  run: ${yamlString('factory run --watch')}`,
    '',
  ].join('\n');
}

const codexAgent = /^\.codex\/agents\/[a-z][a-z0-9-]*\.toml$/;
const roleSkill = (path, prefix) => path.startsWith(prefix) && /^[a-z][a-z0-9-]*\/SKILL\.md$/.test(path.slice(prefix.length));

export const adapters = Object.freeze({
  orca: {
    defaultRunner: 'codex',
    alternative: 'dsh',
    nativeBots: true,
    nativeInit: (cli, team) => [
      '# A clean setup can use codex or dsh. Native Orca requires registered bots and an Orca terminal (ORCA_TERMINAL_HANDLE).',
      `# ${cli} init --runner orca --team ${team}`,
    ],
    render: ctx => [
      ...allRoles(ctx).flatMap(role => [
        { path: `bots/${role.name}/SKILL.md`, content: renderBotSkill(ctx, role) },
        { path: `bots/${role.name}/SOUL.md`, content: renderBotSoul(ctx, role) },
      ]),
      { path: 'orca.yaml', content: renderOrcaYaml(ctx) },
    ],
    isRoleFile: (path, team, inside) => inside && /^bots\/[a-z][a-z0-9-]*\/(?:SOUL|SKILL)\.md$/.test(path),
    project({ get, plan }) {
      plan('orca.yaml', get('orca.yaml'), { optional: true });
    },
  },
  codex: {
    defaultRunner: 'codex',
    alternative: 'dsh',
    render: ctx => allRoles(ctx).map(role => ({
      path: `.codex/agents/${role.name}.toml`, content: renderCodexAgent(ctx, role),
    })),
    isRoleFile: (path, team, inside) => codexAgent.test(path) || (inside && roleSkill(path, 'skills/' + team + '-')),
    project({ bundle, teamName, runtime, plan }) {
      for (const [file, data] of bundle) {
        if (codexAgent.test(file)) plan(file, data);
      }
      const marketplace = {
        name: 'software-factory',
        plugins: [{
          name: 'factory-' + teamName,
          source: { source: 'local', path: './' + runtime.slice(0, -1) },
          policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
          category: 'Developer Tools',
        }],
      };
      plan('.agents/plugins/marketplace.json', JSON.stringify(marketplace, null, 2) + '\n', { optional: true });
    },
  },
  dsh: {
    defaultRunner: 'dsh',
    alternative: 'codex',
    notes: ['DSH uses the current user’s default model unless explicitly overridden.'],
    // DSH discovers skills directly in its plugin package.
    render: () => [],
    isRoleFile: (path, team, inside) => roleSkill(path, '.agents/skills/' + team + '-dsh-') ||
      (inside && roleSkill(path, 'skills/' + team + '-dsh-')),
    project() {},
  },
});

export const TARGETS = Object.freeze(Object.keys(adapters));
