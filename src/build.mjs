// Build native plugins backed by the shared factory CLI.
//
//   build(source, out, teamName = 'standard')
//
// `source` supplies the team definitions and package metadata and
// `out` is the dist directory. One package is generated per target
// (out/orca, out/codex, out/dsh). Everything is rendered from
// source/teams/<teamName>.json, output is byte-for-byte deterministic, and
// the builder never overwrites or deletes a file it did not generate itself
// (tracked through manifest.json in every package).

import { ROLES, withTechRole, WORKFLOW, EVIDENCE_ROLE, botMap, orcaTeam, orcaGroupName } from './contract.mjs';
import { nativeFiles, nativePackage } from './adapters/native.mjs';
import { sharedSkillFiles, skillGuide } from './shared-skills.mjs';
import { TARGETS, adapters, cliUsage, renderBotSkill, rolesTable, workflowTable, yamlString } from './adapters/targets.mjs';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const GENERATOR = 'software-factory';
export const MANIFEST_FORMAT = 1;
export { ROLES };
export { cliUsage, renderBotSkill, renderBotSoul, renderCodexAgent, renderCoordinatorSkill, renderOrcaYaml } from './adapters/targets.mjs';

const SLUG = /^[a-z][a-z0-9-]{0,62}$/;
const DEFAULT_COORDINATOR = {
  description: 'Coordinate intake, evidence, and follow-up with the project owner.',
  prompt: 'Collect acceptance criteria, dependencies and scope. Guide the operator through intake, monitor the queue and escalate held items for human review.',
};

// ---------------------------------------------------------------------------
// Small deterministic serializers

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

const oneLine = (value) => String(value).replace(/\s+/g, ' ').trim();

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// ---------------------------------------------------------------------------
// Team loading

function loadTeam(source, teamName) {
  if (typeof teamName !== 'string' || !SLUG.test(teamName)) {
    throw new Error(`invalid team name: ${JSON.stringify(teamName)}`);
  }
  const file = join(source, 'teams', `${teamName}.json`);
  if (isSymlink(join(source, 'teams')) || !isRegularFile(file)) throw new Error(`team file not found: teams/${teamName}.json`);
  const raw = readFileSync(file, 'utf8');
  let team;
  try {
    team = JSON.parse(raw);
  } catch (err) {
    throw new Error(`teams/${teamName}.json is not valid JSON: ${err.message}`);
  }
  if (!team || typeof team !== 'object' || Array.isArray(team)) {
    throw new Error(`teams/${teamName}.json must contain an object`);
  }
  for (const key of ['name', 'description']) {
    if (typeof team[key] !== 'string' || !team[key].trim()) {
      throw new Error(`teams/${teamName}.json: "${key}" must be a non-empty string`);
    }
  }
  if (!team.roles || typeof team.roles !== 'object' || Array.isArray(team.roles)) {
    throw new Error(`teams/${teamName}.json: "roles" must be an object`);
  }
  team = withTechRole(team);
  const names = Object.keys(team.roles);
  for (const role of ROLES) {
    if (!names.includes(role)) throw new Error(`teams/${teamName}.json: missing role "${role}"`);
  }
  // Canonical roles first in pipeline order, extra roles after, sorted.
  const ordered = [...ROLES, ...names.filter((n) => !ROLES.includes(n)).sort()];
  const roleFrom = (name, value, fallback) => {
    if (!SLUG.test(name)) {
      throw new Error(`teams/${teamName}.json: invalid role name ${JSON.stringify(name)}`);
    }
    let prompt;
    let description;
    if (typeof value === 'string') {
      prompt = value;
    } else if (value && typeof value === 'object' && typeof value.prompt === 'string') {
      prompt = value.prompt;
      if (typeof value.description === 'string') description = value.description;
    }
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new Error(`teams/${teamName}.json: role "${name}" needs a non-empty prompt`);
    }
    return {
      name,
      prompt: prompt.replace(/\r\n?/g, '\n').trim(),
      description: oneLine(description || fallback || `${name} role of the ${team.name} team.`),
    };
  };
  if (names.includes('coordinator')) throw new Error('coordinator belongs at team.coordinator');
  const roles = ordered.map((name) => roleFrom(name, team.roles[name],
    name === 'approve' ? EVIDENCE_ROLE : WORKFLOW.find(stage => stage.id === name)?.output));
  return {
    id: teamName,
    bots: team.bots,
    coordinator: roleFrom('coordinator', team.coordinator ?? DEFAULT_COORDINATOR, DEFAULT_COORDINATOR.description),
    name: oneLine(team.name),
    description: oneLine(team.description),
    roles,
    // Shipped verbatim-equivalent so the runtime sees every field.
    fileContent: json(team),
  };
}

// ---------------------------------------------------------------------------
// Only package metadata and the selected team are build inputs.

function isRegularFile(path) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function loadPackage(source) {
  const pkgFile = join(source, 'package.json');
  if (!isRegularFile(pkgFile)) throw new Error('source is missing package.json');
  try {
    return JSON.parse(readFileSync(pkgFile, 'utf8'));
  } catch (err) {
    throw new Error(`source package.json is not valid JSON: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Renderers. Each target is a function (ctx) => [{ path, content, mode? }].
// Shared pieces are exported so new targets can reuse them.

export function renderPackageJson(ctx) {
  return json(nativePackage(ctx));
}

export function renderAgentsMd(ctx) {
  const { team } = ctx;
  return [
    `# ${team.name} software factory (${ctx.target})`,
    '',
    team.description,
    '',
    '## CLI',
    '',
    cliUsage(ctx),
    '',
    '## Roles',
    '',
    workflowTable(),
    '',
    rolesTable(ctx),
    '',
    `Role prompts live in \`teams/${team.id}.json\`.`,
    '',
    '## Rules',
    '',
    skillGuide(ctx),
    '',
    '- Work only inside the target project. Never read private user configuration or secrets.',
    '- Keep each change scoped to the current work item.',
    ...(ctx.target === 'orca' ? [
      '- Each role uses its own bot and persistent group session. Check the assigned ticket and worktree on every turn.',
      '- Only schedule once in owner Home. Execute and reply in the assigned group seat. Never switch to private chat.',
    ] : []),
    '- Only the engine and authorized human operators may change ticket state.',
    '- Files listed in `manifest.json` are generated. Rebuild instead of editing them.',
    '',
  ].join('\n');
}

export function skillName(ctx) {
  return `${ctx.team.id}-factory`;
}

export function renderSkill(ctx) {
  const { team } = ctx;
  return [
    '---',
    `name: ${skillName(ctx)}`,
    `description: ${yamlString(`Operator reference for the ${team.name} software factory. ${team.description}`)}`,
    '---',
    '',
    `# ${team.name} factory`,
    '',
    team.description,
    '',
    '## Commands',
    '',
    cliUsage(ctx),
    '',
    '## Workflow',
    '',
    skillGuide(ctx),
    '',
    'For the human operator:',
    `1. Queue work with \`add\`, then check \`status\`.`,
    '2. Use `run` to process tickets. The engine controls hand-offs and integration.',
    '3. Use `context <query>` before acting on unfamiliar code.',
    '4. Use `retry <id>` after fixing the cause of a failure or hold, and `retro [--write]` when a batch is done.',
    'A `NO_CHANGES` hold keeps the worktree. Check the build or repair diff before retrying.',
    ...(ctx.target === 'orca' ? [
      'For uncertain schedules, inspect Orca automations and group receipts before deciding whether to retry.',
    ] : []),
    '',
    workflowTable(),
    '',
    '## Roles',
    '',
    rolesTable(ctx),
    '',
  ].join('\n');
}

function workflowFile({ team }) {
  return { path: 'workflow.json', content: json({ team: team.id, stages: WORKFLOW, bots: team.bots, orcaTeam: team.orcaTeam, orcaGroup: team.orcaTeam && orcaGroupName(team.orcaTeam) }) };
}

export function commonFiles(ctx) {
  return [
    ...sharedSkillFiles(),
    ...nativeFiles(ctx, renderBotSkill),
    workflowFile(ctx),
    { path: `teams/${ctx.team.id}.json`, content: ctx.team.fileContent },
    { path: 'package.json', content: renderPackageJson(ctx) },
    { path: 'AGENTS.md', content: renderAgentsMd(ctx) },
    { path: `.agents/skills/${skillName(ctx)}/SKILL.md`, content: renderSkill(ctx) },
  ];
}

// ---------------------------------------------------------------------------
// Keep the public renderer API: a custom target can compose commonFiles(ctx)
// or replace the renderer entirely via build(..., { targets }).
export const targets = Object.fromEntries(TARGETS.map(name => [
  name, ctx => [...commonFiles(ctx), ...adapters[name].render(ctx)],
]));

// Safe writing

function checkRelPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.includes('\\')
    || rel.split('/').some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`unsafe package path: ${JSON.stringify(rel)}`);
  }
}

function within(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function readPreviousManifest(dir, target) {
  const file = join(dir, 'manifest.json');
  if (!existsSync(file) && !isSymlink(file)) return null;
  if (!isRegularFile(file) || lstatSync(file).nlink !== 1) {
    throw new Error(`refusing to overwrite ${file}: expected a regular file with a single link`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`refusing to overwrite ${file}: not generated by ${GENERATOR}`);
  }
  if (!manifest || manifest.generator !== GENERATOR || manifest.target !== target || !Array.isArray(manifest.files)) {
    throw new Error(`refusing to overwrite ${file}: not generated by ${GENERATOR}`);
  }
  const files = new Map();
  for (const entry of manifest.files) {
    checkRelPath(entry?.path);
    files.set(entry.path, entry.sha256);
  }
  return files;
}

function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

// Every existing ancestor between the package root and the file must be a
// real directory, so writes cannot escape through symlinks.
function checkParents(dir, rel) {
  const parts = rel.split('/');
  let cur = dir;
  for (const part of parts.slice(0, -1)) {
    cur = join(cur, part);
    if (!existsSync(cur) && !isSymlink(cur)) return;
    if (!lstatSync(cur).isDirectory()) throw new Error(`refusing to write through ${cur}: not a directory`);
  }
}

function owned(previous, dir, rel) {
  const file = join(dir, ...rel.split('/'));
  if (!existsSync(file) && !isSymlink(file)) return 'absent';
  if (!isRegularFile(file) || lstatSync(file).nlink !== 1) return 'foreign';
  const hash = previous?.get(rel);
  if (!hash) return 'foreign';
  return sha256(readFileSync(file)) === hash ? 'ours' : 'modified';
}

function planTarget(dir, target, files) {
  if (isSymlink(dir) || (existsSync(dir) && !lstatSync(dir).isDirectory())) {
    throw new Error(`refusing to use ${dir}: not a directory`);
  }
  const previous = existsSync(dir) ? readPreviousManifest(dir, target) : null;
  const wanted = new Set(files.map((f) => f.path));
  for (const f of files) {
    checkParents(dir, f.path);
    const state = owned(previous, dir, f.path);
    if (state === 'foreign') throw new Error(`refusing to overwrite ${join(dir, f.path)}: not generated by ${GENERATOR}`);
    if (state === 'modified') throw new Error(`refusing to overwrite ${join(dir, f.path)}: modified since last build`);
  }
  const stale = [];
  for (const rel of previous ? [...previous.keys()].sort() : []) {
    if (wanted.has(rel)) continue;
    checkParents(dir, rel);
    const state = owned(previous, dir, rel);
    if (state === 'modified') throw new Error(`refusing to delete ${join(dir, rel)}: modified since last build`);
    if (state === 'ours') stale.push(rel);
  }
  return { stale };
}

function applyTarget(dir, files, stale) {
  for (const rel of stale) {
    unlinkSync(join(dir, ...rel.split('/')));
    // Remove directories emptied by the deletion, never the package root.
    let parent = dirname(join(dir, ...rel.split('/')));
    while (parent !== dir && within(dir, parent) && readdirSync(parent).length === 0) {
      rmdirSync(parent);
      parent = dirname(parent);
    }
  }
  for (const f of files) {
    const file = join(dir, ...f.path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, f.content);
    chmodSync(file, f.mode ?? 0o644);
  }
}

// ---------------------------------------------------------------------------

export function build(source, out, teamName = 'standard', options = {}) {
  if (typeof source !== 'string' || !isAbsolute(source)) throw new Error('source must be an absolute path');
  if (typeof out !== 'string' || !isAbsolute(out)) throw new Error('out must be an absolute path');
  source = resolve(source);
  out = resolve(out);
  if (within(out, source)) throw new Error('out must not contain the source directory');
  for (const sub of ['bin', 'src', 'teams']) {
    if (within(join(source, sub), out)) throw new Error(`out must not be inside source/${sub}`);
  }
  if (isSymlink(out) || (existsSync(out) && !lstatSync(out).isDirectory())) {
    throw new Error(`refusing to use ${out}: not a directory`);
  }

  const renderers = options.targets ?? targets;
  const team = loadTeam(source, teamName);
  const pkg = loadPackage(source);

  // Render and validate every target before writing anything.
  const plans = Object.keys(renderers).sort().map((target) => {
    if (!SLUG.test(target)) throw new Error(`invalid target name: ${JSON.stringify(target)}`);
    const instance = target === 'orca' && options.orcaTeam !== undefined ? orcaTeam(options.orcaTeam) : undefined;
    const targetTeam = { ...team, bots: botMap(team, undefined, instance) };
    if (instance) targetTeam.orcaTeam = instance;
    const ctx = { target, team: targetTeam, pkg };
    const entries = renderers[target](ctx);
    const workflow = workflowFile(ctx);
    const filesForTarget = entries.some(f => f.path === workflow.path) ? entries : [...entries, workflow];
    const rendered = filesForTarget.map((f) => ({
      path: f.path,
      content: Buffer.isBuffer(f.content) ? f.content : Buffer.from(String(f.content), 'utf8'),
      mode: f.mode,
    }));
    const seen = new Set();
    for (const f of rendered) {
      checkRelPath(f.path);
      if (f.path === workflow.path && !f.content.equals(Buffer.from(workflow.content))) {
        throw new Error(`renderer does not match the workflow contract: ${target}`);
      }
      if (f.path === 'manifest.json' || seen.has(f.path)) throw new Error(`duplicate package path: ${target}/${f.path}`);
      seen.add(f.path);
    }
    rendered.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const manifest = {
      generator: GENERATOR,
      format: MANIFEST_FORMAT,
      target,
      team: team.id,
      version: typeof pkg.version === 'string' ? pkg.version : '0.0.0',
      files: rendered.map((f) => ({ path: f.path, sha256: sha256(f.content) })),
    };
    const files = [...rendered, { path: 'manifest.json', content: Buffer.from(json(manifest), 'utf8') }];
    const dir = join(out, target);
    return { target, dir, files: rendered, all: files, ...planTarget(dir, target, rendered) };
  });

  const result = {};
  for (const plan of plans) {
    applyTarget(plan.dir, plan.all, plan.stale);
    result[plan.target] = { dir: plan.dir, files: plan.all.map((f) => f.path) };
  }
  return result;
}
