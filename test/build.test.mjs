import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { build } from '../src/build.mjs';
import { adapters, TARGETS } from '../src/adapters/targets.mjs';
import { ROLES, WORKFLOW, botMap, permissionFor } from '../src/contract.mjs';
import { createHash } from 'node:crypto';

const roots = [];
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const TEAM = {
  name: 'Standard',
  description: 'Builds and maintains software.',
  roles: {
    spec: '编写规格，检查中文与标点：“引号”和\\反斜杠\\。',
    tech: 'Plan the technical tasks.',
    build: 'Implement it.\nWith tests.',
    review: 'Review it.',
    repair: 'Repair it.',
    approve: 'Approve it.',
  },
};

// Minimal TOML reader for the emitted files: key = "basic" or key = """multiline""".
// Validates that Chinese text stays raw UTF-8 and that escapes round-trip.
function parseToml(text) {
  const out = {};
  let i = 0;
  const readString = () => {
    const multiline = text.startsWith('"""', i);
    if (multiline) {
      i += 3;
      if (text[i] === '\n') i++;
    } else i++;
    let v = '';
    const end = multiline ? '"""' : '"';
    while (i < text.length) {
      if (text.startsWith(end, i)) { i += end.length; return v; }
      const ch = text[i++];
      if (ch === '\\') {
        const n = text[i++];
        if (n === 'n') v += '\n';
        else if (n === 't') v += '\t';
        else if (n === 'r') v += '\r';
        else if (n === '"') v += '"';
        else if (n === '\\') v += '\\';
        else if (n === 'u') { v += String.fromCharCode(parseInt(text.slice(i, i + 4), 16)); i += 4; }
        else throw new Error(`bad escape \\${n}`);
      } else if (ch === '\r') throw new Error('raw CR in TOML string');
      else if (ch === '\n' || ch === '\t') {
        if (!multiline) throw new Error('raw control character in single-line TOML string');
        v += ch;
      } else if (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) throw new Error('raw control character in TOML string');
      else v += ch;
    }
    throw new Error('unterminated TOML string');
  };
  while (i < text.length) {
    const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*/.exec(text.slice(i));
    if (!m) { i++; continue; }
    i += m[0].length;
    out[m[1]] = readString();
  }
  return out;
}

function fakeSource() {
  const root = mkdtempSync(join(tmpdir(), 'sf-build-'));
  roots.push(root);
  const src = join(root, 'source');
  const put = (rel, content) => {
    const file = join(src, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  };
  put('bin/factory.mjs', '#!/usr/bin/env node\nconsole.log("factory");\n');
  put('src/cli.mjs', 'export const cli = 1;\n');
  put('src/lib/util.mjs', 'export const util = 1;\n');
  put('src/web.html', '<!doctype html><title>board</title><h1>工厂看板</h1>\n');
  put('src/notes.md', 'not source\n');
  put('src/other.html', 'not the board\n');
  put('src/cli.test.mjs', 'test file\n');
  put('teams/standard.json', JSON.stringify(TEAM));
  put('package.json', JSON.stringify({ name: 'software-factory', version: '1.2.3', type: 'module' }));
  // Workspace state and private config that must never be shipped.
  put('.factory/state/items.json', '{"m":"LEAK_STATE_9f3"}\n');
  put('.factory/local.json', '{"m":"LEAK_LOCAL_9f3"}\n');
  put('.env', 'LEAK_ENV_9f3=1\n');
  return { root, src, out: join(root, 'dist') };
}

function listFiles(dir, rel = '') {
  const out = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else out.push(r);
  }
  return out;
}

const snapshot = (dir) => Object.fromEntries(listFiles(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));

test('native packages share workflow data and reference the installed CLI without bundling its sources', () => {
  const { src, out } = fakeSource();
  build(src, out);
  assert.deepEqual(readdirSync(out).sort(), ['codex', 'dsh', 'orca']);
  for (const target of ['codex', 'dsh', 'orca']) {
    const dir = join(out, target);
    const files = listFiles(dir);
    for (const f of ['teams/standard.json',
      'workflow.json', 'package.json', 'AGENTS.md', '.agents/skills/standard-factory/SKILL.md', 'manifest.json']) {
      assert.ok(files.includes(f), `${target} missing ${f}`);
    }
    assert.ok(!files.some(f => /^(bin|src|\.factory)\//.test(f) || f === '.env'));
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'teams/standard.json'), 'utf8')), TEAM);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'workflow.json'))), {
      team: 'standard', stages: WORKFLOW, bots: botMap(TEAM),
    });
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    assert.equal(pkg.version, '1.2.3');
    assert.equal(pkg.bin, undefined);
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    for (const cmd of ['init --runner', 'add <id> <title> <body>', 'status', 'run [--watch]',
      'planning run [--watch]', 'pipeline status', 'knowledge read <index> <path>', 'web [--port <port>]', 'retry <id>', 'context <query>', 'retro [--write]']) {
      assert.ok(agents.includes(cmd), `${target} AGENTS.md lacks ${cmd}`);
    }
    assert.match(agents, /web \[--port <port>\][^\n]*default 4317, 0 = auto/);
    assert.match(agents, /retro \[--write\][^\n]*print a retrospective. --write saves it/);
    assert.ok(agents.includes('--entry product|technical'));
    assert.ok(agents.includes('factory spec answer <id> <questionId> <answer>'));
    assert.ok(agents.includes('factory web '));
    assert.ok(agents.includes('factory retro [--write]'));
    const skill = readFileSync(join(dir, '.agents/skills/standard-factory/SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: standard-factory\ndescription: ".+"\n---\n/);
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.target, target);
    assert.deepEqual(manifest.files.map((f) => f.path), files.filter((f) => f !== 'manifest.json').sort());
    for (const file of manifest.files) {
      const bytes = readFileSync(join(dir, file.path));
      assert.equal(file.sha256, createHash('sha256').update(bytes).digest('hex'));
    }
    const all = Object.values(snapshot(dir)).join('\n');
    assert.doesNotMatch(all, /LEAK_|bin\/factory\.mjs|\/path\/to\/dist|factorySourceName/);
  }
});

test('legacy team templates inherit only the missing tech role in each package', () => {
  const { src, out } = fakeSource();
  const standard = JSON.parse(readFileSync(new URL('../teams/standard.json', import.meta.url)));
  const legacy = structuredClone(TEAM);
  delete legacy.roles.tech;
  const file = join(src, 'teams/legacy.json');
  writeFileSync(file, JSON.stringify(legacy));
  build(src, out, 'legacy');
  assert.deepEqual(JSON.parse(readFileSync(file)), legacy);
  for (const target of TARGETS) {
    const team = JSON.parse(readFileSync(join(out, target, 'teams/legacy.json')));
    assert.deepEqual(team.roles, { ...legacy.roles, tech: standard.roles.tech });
  }
  const tech = parseToml(readFileSync(join(out, 'codex/.codex/agents/tech.toml'), 'utf8'));
  assert.equal(tech.sandbox_mode, 'read-only');
  assert.ok(tech.developer_instructions.includes(standard.roles.tech.prompt));
  for (const path of ['orca/bots/tech/SOUL.md', 'dsh/skills/legacy-dsh-tech/SKILL.md']) {
    assert.ok(readFileSync(join(out, path), 'utf8').includes(standard.roles.tech.prompt));
  }
  legacy.roles.tech = '';
  writeFileSync(file, JSON.stringify(legacy));
  assert.throws(() => build(src, out, 'legacy'), /role "tech" needs a non-empty prompt/);
});

test('native descriptors point at shipped plugin files and role skills', () => {
  const { src, out } = fakeSource();
  build(src, out);
  const read = path => JSON.parse(readFileSync(join(out, path), 'utf8'));
  const orca = read('orca/orca-plugin.json');
  const panel = orca.contributes.panels.find(item => item.id === 'factory');
  const html = readFileSync(join(out, 'orca', panel.entry), 'utf8');
  assert.ok(html.includes('factory status'));
  assert.match(html, /pr-ready · 待创建 PR/);
  assert.match(html, /pr-open · 已创建 PR/);
  const codex = read('codex/.codex-plugin/plugin.json');
  assert.equal(codex.name, 'factory-standard');
  const dsh = read('dsh/package.json');
  assert.equal(dsh.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(existsSync(join(out, 'dsh', dsh.dsh.bundle.patch)));
  for (const role of ['coordinator', ...ROLES]) {
    const name = 'standard-' + role;
    const skill = readFileSync(join(out, 'codex', codex.skills, name, 'SKILL.md'), 'utf8');
    assert.ok(skill.startsWith(`---\nname: ${name}\n`));
  }
});

test('codex package has one agent TOML per role', () => {
  const { src, out } = fakeSource();
  build(src, out);
  const dir = join(out, 'codex/.codex/agents');
  assert.deepEqual(readdirSync(dir).sort(), ['coordinator', ...ROLES].map(role => role + '.toml').sort());
  const specText = readFileSync(join(dir, 'spec.toml'), 'utf8');
  assert.match(specText, /^name = "standard-spec"$/m);
  assert.match(specText, /^description = ".+"$/m);
  assert.match(specText, /^sandbox_mode = "read-only"$/m);
  assert.match(specText, /^developer_instructions = """\n/m);
  assert.ok(specText.includes('中文与标点：“引号”和\\\\反斜杠\\\\。'), 'escapes and Chinese survive');
  const parsed = parseToml(specText);
  assert.equal(parsed.name, 'standard-spec');
  assert.equal(parsed.sandbox_mode, 'read-only');
  assert.ok(parsed.description.length > 0);
  // Chinese stays raw UTF-8 in the TOML value and the prompt survives the trip.
  assert.ok(parsed.developer_instructions.includes(TEAM.roles.spec), parsed.developer_instructions);
  assert.ok(parsed.developer_instructions.startsWith('You are the spec agent of the Standard software factory.\n'));
  assert.ok(parsed.developer_instructions.endsWith('Work only inside the current project and only on the assigned work item.\n'));
  assert.match(readFileSync(join(dir, 'review.toml'), 'utf8'), /^sandbox_mode = "read-only"$/m);
  assert.match(readFileSync(join(dir, 'approve.toml'), 'utf8'), /^sandbox_mode = "read-only"$/m);
  for (const role of ['build', 'repair']) {
    const toml = readFileSync(join(dir, `${role}.toml`), 'utf8');
    assert.match(toml, /^sandbox_mode = "workspace-write"$/m);
    const p2 = parseToml(toml);
    assert.equal(p2.sandbox_mode, 'workspace-write');
    assert.ok(p2.developer_instructions.includes(TEAM.roles[role]));
  }
  const buildToml = parseToml(readFileSync(join(dir, 'build.toml'), 'utf8'));
  assert.ok(buildToml.developer_instructions.includes('Implement it.\nWith tests.\n'));
});

test('TOML keeps Chinese and control characters intact', () => {
  const { src, out } = fakeSource();
  const team = {
    ...TEAM,
    name: '中文团队',
    description: '中文描述',
    roles: {
      ...TEAM.roles,
      spec: '第一行"引号"\n\t第二行 \\ 反斜杠 "双引号"',
    },
  };
  writeFileSync(join(src, 'teams/cn.json'), JSON.stringify(team));
  build(src, out, 'cn');
  const text = readFileSync(join(out, 'codex/.codex/agents/spec.toml'), 'utf8');
  assert.ok(text.includes('第一行\\"引号\\"'), 'quotes are escaped in TOML');
  assert.ok(text.includes('第二行'), 'Chinese text stays raw UTF-8');
  const parsed = parseToml(text);
  assert.equal(parsed.name, 'cn-spec');
  assert.ok(parsed.developer_instructions.includes('第一行"引号"\n\t第二行 \\ 反斜杠 "双引号"'));
  assert.ok(parsed.developer_instructions.includes('中文团队'));
});

test('orca package has bot skills, coordinator and orca.yaml', () => {
  const { src, out } = fakeSource();
  build(src, out);
  const dir = join(out, 'orca');
  assert.deepEqual(readdirSync(join(dir, 'bots')).sort(), ['coordinator', ...ROLES].sort());
  const bot = readFileSync(join(dir, 'bots/build/SKILL.md'), 'utf8');
  assert.match(bot, /^---\nname: standard-build\n/);
  assert.ok(bot.includes('Implement it.\nWith tests.'));
  const coordinator = readFileSync(join(dir, 'bots/coordinator/SKILL.md'), 'utf8');
  assert.match(coordinator, /^---\nname: standard-coordinator\n/);
  assert.ok(coordinator.includes('`held`'), 'coordinator explains held items factually');
  assert.ok(!coordinator.includes('rejects twice'), 'no invented escalation rule');
  const yaml = readFileSync(join(dir, 'orca.yaml'), 'utf8');
  assert.match(yaml, /^scripts:\n  run: "factory run --watch"$/m);
  assert.ok(!yaml.includes('bots:'), 'orca.yaml must not carry unsupported bots config');
  assert.ok(!/^\s+command:/m.test(yaml), 'orca.yaml must not use run.command');
  assert.ok(!/^run:/m.test(yaml), 'orca.yaml run must live under scripts');
  // Keep the Orca bot skill directory in the package.
  for (const role of ['coordinator', ...ROLES]) {
    assert.ok(existsSync(join(dir, `bots/${role}/SKILL.md`)), `missing bots/${role}/SKILL.md`);
  }
});

test('DSH ships all role skills and no model patches', () => {
  const { src, out } = fakeSource();
  build(src, out);
  const dir = join(out, 'dsh');
  assert.equal(existsSync(join(dir, 'patches')), false);
  for (const role of ['coordinator', ...ROLES]) {
    const name = `standard-dsh-${role}`;
    assert.ok(!existsSync(join(dir, '.agents/skills', name)));
    const skill = readFileSync(join(dir, 'skills', name, 'SKILL.md'), 'utf8');
    assert.ok(skill.startsWith(`---\nname: ${name}\n`));
    assert.ok(skill.includes('DSH 默认模型'));
  }
});

test('registered targets share the CLI list, renderer, installation projection and documented runner', async () => {
  const { targets } = await import('../src/build.mjs');
  const { src, out } = fakeSource();
  build(src, out);
  assert.deepEqual(TARGETS, ['orca', 'codex', 'dsh']);
  assert.deepEqual(Object.keys(targets), TARGETS);
  for (const name of TARGETS) {
    const { defaultRunner, project, render } = adapters[name];
    assert.equal(typeof project, 'function');
    assert.equal(typeof render, 'function');
    assert.equal(defaultRunner, name === 'dsh' ? 'dsh' : 'codex');
    const guide = readFileSync(join(out, name, 'AGENTS.md'), 'utf8');
    assert.ok(guide.includes(`init --runner ${defaultRunner}`));
  }
});

test('role prompts, workflow, bot mapping and permissions agree across targets', () => {
  const { src, out } = fakeSource();
  const team = {
    ...TEAM, coordinator: { description: '人工协调', prompt: '审查待办并指导操作员。' },
    roles: { ...TEAM.roles, approve: { description: '质量审批', prompt: '检查全部交付证据。' } },
    bots: { coordinator: '项目负责人', spec: '方案设计' },
  };
  writeFileSync(join(src, 'teams/sample.json'), JSON.stringify(team));
  build(src, out, 'sample');
  const read = file => readFileSync(join(out, file), 'utf8');
  for (const target of ['dsh', 'codex', 'orca']) {
    assert.deepEqual(JSON.parse(read(target + '/workflow.json')), {
      team: 'sample', stages: WORKFLOW, bots: botMap(team),
    });
    const agents = read(target + '/AGENTS.md');
    for (const stage of WORKFLOW) assert.ok(agents.includes(stage.next));
    assert.ok(agents.includes('项目负责人'));
    for (const name of ['factory-docs', 'factory-spec', 'factory-skill-creator', 'factory-mcp-builder', 'factory-readme-creator']) {
      assert.ok(agents.includes(name));
      assert.ok(read(target + '/.agents/skills/sample-factory/SKILL.md').includes(name));
      assert.ok(read(target + '/skills/' + name + '/SKILL.md').includes('name: ' + name + '\n'));
    }
    assert.ok(agents.includes('.factory/tools/' + target + '/skills/'));
  }
  assert.match(read('orca/orca.yaml'), /--runner orca.*已命名实例.*7 个已绑定的机器人 ID.*原生群.*普通终端/);
  assert.match(read('orca/AGENTS.md'), /persistent group session/);
  assert.match(read('orca/.agents/skills/sample-factory/SKILL.md'), /Orca automations and group receipts/);
  for (const role of ['coordinator', ...ROLES]) {
    const definition = role === 'coordinator' ? team.coordinator : team.roles[role];
    const toml = parseToml(read(`codex/.codex/agents/${role}.toml`));
    assert.equal(toml.sandbox_mode, permissionFor(role));
    if (definition.description) assert.equal(toml.description, definition.description);
    const stage = WORKFLOW.find(s => s.id === role);
    const artifacts = [toml.developer_instructions, read(`orca/bots/${role}/SOUL.md`),
      read(`orca/bots/${role}/SKILL.md`), read(`dsh/skills/sample-dsh-${role}/SKILL.md`)];
    for (const text of artifacts.slice(1, 3)) {
      assert.ok(text.includes('--runs-in chat:<memberSessionId> --once'));
      assert.ok(text.includes('固定群会话') && text.includes('逐单核对工单、岗位与工作树'));
      assert.doesNotMatch(text, /FACTORY_RESULT_|orca orchestration reply|--chat new|ORCA_TERMINAL_HANDLE/);
    }
    for (const text of [artifacts[0], artifacts[3]]) assert.ok(!text.includes('--runs-in chat:'));
    for (const text of artifacts) {
      assert.ok(text.includes('factory-docs') && text.includes('factory-mcp-builder'));
      assert.ok(text.includes(definition.prompt ?? definition));
      assert.ok(text.includes(permissionFor(role)));
      assert.match(text, /禁止执行 factory approve 或 factory reject/);
      assert.match(text, /禁止代替操作员执行 factory pr open、factory pr sync/);
      assert.doesNotMatch(text, /PASS 或 FAIL|MERGE 或 HOLD|末行裁定/);
      if (role === 'approve') assert.match(text, /仅供人工按需调用.*无审批权/);
      if (stage) assert.ok(text.includes(stage.output) && text.includes(stage.next));
    }
  }
});

test('changing or removing local CLI and web sources leaves plugin output identical', () => {
  const { src, out } = fakeSource();
  build(src, out);
  const first = snapshot(out);
  for (const name of ['bin', 'src']) rmSync(join(src, name), { recursive: true });
  build(src, out);
  assert.deepEqual(snapshot(out), first);
});

test('output is deterministic and rebuilds cleanly', () => {
  const a = fakeSource();
  const b = fakeSource();
  build(a.src, a.out);
  build(b.src, b.out);
  assert.deepEqual(snapshot(a.out), snapshot(b.out));
  const first = snapshot(a.out);
  build(a.src, a.out);
  assert.deepEqual(snapshot(a.out), first);
});

// Simulate an older full bundle using the public renderer extension point.
function buildLegacy(src, out) {
  build(src, out, 'standard', { targets: { codex: () => [
    { path: 'bin/factory.mjs', content: 'old cli' },
    { path: 'src/lib/util.mjs', content: 'old runtime' },
    { path: 'src/web.html', content: 'old board' },
  ] } });
}

test('a rebuild removes stale copies of the CLI, runtime and board', () => {
  const { src, out } = fakeSource();
  buildLegacy(src, out);
  assert.ok(existsSync(join(out, 'codex/src/lib/util.mjs')));
  build(src, out);
  for (const folder of ['bin', 'src']) assert.ok(!existsSync(join(out, 'codex', folder)));
  assert.ok(existsSync(join(out, 'codex/workflow.json')));
});

test('a rebuild refuses to remove locally edited legacy sources', () => {
  const { src, out } = fakeSource();
  buildLegacy(src, out);
  writeFileSync(join(out, 'codex/src/web.html'), 'local changes');
  const before = snapshot(out);
  assert.throws(() => build(src, out), /refusing to delete/);
  assert.deepEqual(snapshot(out), before);
});

test('refuses to overwrite files it did not generate', () => {
  const { src, out } = fakeSource();
  mkdirSync(join(out, 'codex'), { recursive: true });
  writeFileSync(join(out, 'codex/AGENTS.md'), 'mine\n');
  assert.throws(() => build(src, out), /refusing to overwrite/);
  assert.equal(readFileSync(join(out, 'codex/AGENTS.md'), 'utf8'), 'mine\n');
  assert.ok(!existsSync(join(out, 'dsh')), 'nothing written when a target fails validation');
});

test('refuses to overwrite a foreign manifest or edited generated file', () => {
  const { src, out } = fakeSource();
  mkdirSync(join(out, 'dsh'), { recursive: true });
  writeFileSync(join(out, 'dsh/manifest.json'), '{"other":true}\n');
  assert.throws(() => build(src, out), /not generated by software-factory/);

  const second = fakeSource();
  build(second.src, second.out);
  writeFileSync(join(second.out, 'orca/orca.yaml'), 'edited\n');
  assert.throws(() => build(second.src, second.out), /modified since last build/);
  assert.equal(readFileSync(join(second.out, 'orca/orca.yaml'), 'utf8'), 'edited\n');
});

test('unrelated files in a package are kept', () => {
  const { src, out } = fakeSource();
  build(src, out);
  writeFileSync(join(out, 'codex/NOTES.txt'), 'keep\n');
  build(src, out);
  assert.equal(readFileSync(join(out, 'codex/NOTES.txt'), 'utf8'), 'keep\n');
});

test('rebuilding does not alter a hard-linked manifest or generated file', () => {
  for (const path of ['manifest.json', 'workflow.json']) {
    const { root, src, out } = fakeSource();
    build(src, out);
    linkSync(join(out, 'codex', path), join(root, 'external'));
    assert.throws(() => build(src, out), /refusing to overwrite/);
  }
});

test('ignores symlinked source trees and refuses linked team or package inputs', () => {
  const { src, out, root } = fakeSource();
  for (const name of ['bin', 'src']) {
    rmSync(join(src, name), { recursive: true });
    symlinkSync(root, join(src, name));
  }
  build(src, out);
  for (const target of TARGETS) {
    assert.ok(!listFiles(join(out, target)).some(file => /^(bin|src)\//.test(file)));
  }
  for (const name of ['teams', 'teams/standard.json', 'package.json']) {
    const linked = fakeSource();
    rmSync(join(linked.src, name), { recursive: true });
    symlinkSync(join(src, name), join(linked.src, name));
    assert.throws(() => build(linked.src, linked.out), /team file not found|missing package/);
    assert.ok(!existsSync(linked.out));
  }
});

test('refuses symlinked generated files and ancestor directories, including stale paths', () => {
  for (const path of ['workflow.json', '.codex/agents', 'src/lib']) {
    const { src, out, root } = fakeSource();
    if (path.startsWith('src/')) buildLegacy(src, out);
    else build(src, out);
    const file = join(out, 'codex', path);
    rmSync(file, { recursive: true });
    symlinkSync(root, file);
    assert.throws(() => build(src, out), /refusing to (write through|overwrite)/);
  }
});

test('validates arguments and team file', () => {
  const { src, out } = fakeSource();
  assert.throws(() => build('relative', out), /absolute/);
  assert.throws(() => build(src, 'dist'), /absolute/);
  assert.throws(() => build(src, out, '../x'), /invalid team name/);
  assert.throws(() => build(src, out, 'missing'), /team file not found/);
  writeFileSync(join(src, 'teams/bad.json'), JSON.stringify({ name: 'x', description: 'y', roles: { spec: 'a' } }));
  assert.throws(() => build(src, out, 'bad'), /missing role "build"/);
  assert.throws(() => build(src, join(src, 'src/dist')), /inside source/);
});

test('supports custom team names and extensible renderers', async () => {
  const { src, out } = fakeSource();
  writeFileSync(join(src, 'teams/web.json'), JSON.stringify({ ...TEAM, name: 'Web' }));
  const { targets, commonFiles } = await import('../src/build.mjs');
  build(src, out, 'web', { targets: { ...targets, extra: (ctx) => [...commonFiles(ctx), { path: 'EXTRA.txt', content: ctx.team.name }] } });
  assert.ok(existsSync(join(out, 'codex/teams/web.json')));
  assert.ok(existsSync(join(out, 'codex/.agents/skills/web-factory/SKILL.md')));
  assert.equal(readFileSync(join(out, 'extra/EXTRA.txt'), 'utf8'), 'Web');
});

test('a minimal custom renderer also gets the shared workflow contract', () => {
  const { src, out } = fakeSource();
  build(src, out, 'standard', { targets: { tiny: () => [] } });
  const workflow = JSON.parse(readFileSync(join(out, 'tiny/workflow.json')));
  assert.deepEqual(workflow, { team: 'standard', stages: WORKFLOW, bots: botMap(TEAM) });
  assert.throws(() => build(src, out, 'standard', { targets: {
    tiny: () => [{ path: 'workflow.json', content: '{}' }],
  } }), /workflow contract/);
});
