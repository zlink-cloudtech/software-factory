import './isolated-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { enqueue, retry, run, status } from '../src/engine.mjs'
import { specReply } from './worker-fixture.mjs'
import { deliveryPrompt, inspectDelivery } from '../src/productivity.mjs'

const cli = fileURLToPath(new URL('../bin/factory.mjs', import.meta.url))
const config = {issues:{provider:'none'},baseBranch:'main',check:[process.execPath,'-e','console.log("project checks")']}
function project(t,{legacy=false}={}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-kind-')))
  t.after(() => rmSync(root, {recursive:true,force:true}))
  const git = (...args) => execFileSync('git',args,{cwd:root,stdio:'pipe'})
  git('init','-b','main')
  git('config','user.name','Factory test')
  git('config','user.email','test@example.invalid')
  git('config','commit.gpgsign','false')
  git('config','core.hooksPath','/dev/null')
  if (legacy) mkdirSync(join(root,'.factory/state'),{recursive:true})
  writeFileSync(join(root,'.gitignore'),'.factory/state/\n')
  git('add','.')
  git('commit','-m','seed')
  return root
}

test('add preserves JSON, validates kind and supports old queues, dependencies and retry', t => {
  const cwd = project(t,{legacy:true})
  const add = (...args) => spawnSync(process.execPath,[cli,'add',...args],{cwd,encoding:'utf8'})
  assert.equal(JSON.parse(add('base','title','body').stdout).kind,'software')
  const next = add('api','title','body','--after','base','--kind','mcp')
  assert.match(next.stderr,/MCP.*离线测试/)
  assert.deepEqual(JSON.parse(next.stdout).dependsOn,['base'])
  for (const invalid of ['bad','__proto__','toString','']) {
    const result = add('bad','title','body','--kind',invalid)
    assert.equal(result.status,2)
    assert.match(result.stderr,/--kind/)
  }
  const [base, api] = status(cwd)
  assert.equal(api.kind,'mcp')
  assert.equal(api.entry,'product')
  delete base.kind
  delete base.entry
  const queue = join(cwd,'.factory/state/queue')
  writeFileSync(join(queue,'base.json'),JSON.stringify(base))
  writeFileSync(join(queue,'api.json'),JSON.stringify({...api,state:'held'}))
  assert.equal(status(cwd)[0].kind,'software')
  assert.equal(status(cwd)[0].entry,'product')
  const retried = retry(cwd,'api')
  assert.equal(retried.kind,'mcp')
  assert.equal(retried.entry,'product')
})

test('all roles get docs and only the requested specialist guide, including without installation', t => {
  const root = project(t)
  const local = join(root,'.factory/tools/dsh/skills/factory-docs/SKILL.md')
  mkdirSync(dirname(local),{recursive:true})
  writeFileSync(local,'guide')
  assert.ok(deliveryPrompt(root,'dsh','software').includes(local))
  for (const [kind, guide] of [['skill','skill-creator'],['mcp','mcp-builder'],['readme','readme-creator']]) {
    const prompt = deliveryPrompt(root,'orca',kind)
    assert.match(prompt,/skills\/factory-docs\/SKILL.md/)
    assert.ok(prompt.includes('skills/factory-' + guide + '/SKILL.md'))
    assert.equal(prompt.split('\n').filter(line => line.endsWith('/SKILL.md')).length,2)
  }
  rmSync(local)
  symlinkSync(cli,local)
  assert.ok(!deliveryPrompt(root,'dsh','software').includes(local))
})

const inspect = (kind, files) => inspectDelivery(kind,Object.keys(files).map(file => ({file,blob:file})),file => files[file])

test('static evidence is specific to the requested artifact', () => {
  assert.ok(!inspect('readme',{'other.md':'# Heading\nbody'}).ok)
  assert.ok(!inspect('readme',{'README.md':'# Heading\n<!-- placeholder -->'}).ok)
  assert.ok(inspect('readme',{'sub/README.md':'# Tool\n\n## Usage\nRun tool.'}).ok)
  assert.ok(!inspect('skill',{'demo/SKILL.md':'---\nname: example\ndescription: Example.\n---\nBody'}).ok)
  assert.ok(!inspect('skill',{'demo/SKILL.md':'---\nname: demo\ndescription: \n---\nBody'}).ok)
  const server = {'server.ts':'server.registerTool("ping", handler)'}
  assert.ok(!inspect('mcp',server).ok)
  assert.ok(!inspect('mcp',{...server,'server.test.ts':'// assert.equal(1,1)'}).ok)
  assert.ok(inspect('mcp',{...server,'server.test.ts':'expect(reply).toBe("ok")'}).ok)
  assert.ok(inspect('mcp',{'server.py':'mcp = FastMCP("demo")','tests/test_demo.py':'assert ping() == 42'}).ok)
})

test('dependency files, fenced headings and missing descriptions are not deliveries', () => {
  const skill = '---\nname: demo\ndescription: Demo\n---\nBody'
  for (const prefix of ['node_modules/dep/', 'src/.venv/site/', 'src/node_modules/lib/', '.venv/']) {
    assert.ok(!inspect('readme',{[prefix+'README.md']:'# Heading\nBody'}).ok)
    assert.ok(!inspect('skill',{[prefix+'demo/SKILL.md']:skill}).ok)
    assert.ok(!inspect('mcp',{[prefix+'api.py']:'mcp.tool()', 'test_app.py':'assert ok'}).ok)
  }
  for (const fence of ['```','~~~~']) {
    assert.ok(!inspect('readme',{'README.md':fence+'md\n# Example\nBody\n'+fence}).ok)
    assert.ok(inspect('readme',{'README.md':fence+'md\nExample\n'+fence+'\n# Service\nBody'}).ok)
  }
  for (const field of ['', 'metadata:\n  description: Demo', 'description: "" # empty', 'description: # todo']) {
    assert.ok(!inspect('skill',{'demo/SKILL.md':skill.replace('description: Demo',field)}).ok)
  }
  assert.ok(inspect('skill',{'demo/SKILL.md':skill.replace('description: Demo','description: |\n  Demo')}).ok)
})

test('MCP registration and assertions ignore comments and quoted examples', () => {
  const js = (server, check) => inspect('mcp',{'api.ts':server,'api.test.js':check}).ok
  const handler = 'const url = "https://test"; server.registerTool(/* name */ "ping", handler)'
  const check = 'import assert from "node:assert"; assert.equal(ping(), "pong")'
  assert.ok(js(handler, check))
  assert.ok(!js('/* tool( */ const n = 1 // resource(', check))
  assert.ok(!js('const example = `new McpServer("demo")`', check))
  assert.ok(!js(handler, "import assert from 'node:assert'; console.log('expect(') /* assert.ok(true) */"))
  const py = (server, check) => inspect('mcp',{'api.py':server,'test_api.py':check}).ok
  assert.ok(!py('"""\nFastMCP("demo")\n"""\npass', 'assert ok'))
  assert.ok(!py('@mcp.tool()', 'print("assert ok") # assert ok'))
  assert.ok(py('@mcp.tool()\ndef ping(): return "pong"', 'assert "pong" == ping()'))
})

test('failed evidence triggers repair before review, and is rechecked on the merged tree', async t => {
  const root = project(t,{legacy:true})
  enqueue(root,{id:'demo',title:'Produce a skill',kind:'skill'})
  const roles = []
  const [result] = await run(root,config,async task => {
    const {ticket,role,cwd,feedback,checks} = task
    assert.equal(ticket.kind,'skill')
    assert.equal(ticket.type,'doc')
    roles.push(role)
    if (role === 'build') writeFileSync(join(cwd,'unrelated.txt'),'not a skill')
    if ((task.phase ?? role) === 'repair') {
      assert.match(feedback,/SKILL.md/)
      assert.equal(JSON.parse(checks).skipped,true)
      mkdirSync(join(cwd,'demo'))
      writeFileSync(join(cwd,'demo/SKILL.md'),'---\nname: demo\ndescription: Run a demo\n---\nRun the command.')
    }
    return specReply(task) ?? {text:'evidence',verdict:{review:'PASS',approve:'MERGE'}[role]}
  })
  assert.equal(result.state,'merged',result.error)
  assert.deepEqual(roles,['spec','spec','tech','review','build','repair','review'])
  for (const phase of ['check','integration-check']) {
    const evidence = JSON.parse(readFileSync(join(root,'.factory/state/runs/demo/1/1-' + phase + '.json')))
    assert.equal(evidence.delivery.evidence.skill,'demo/SKILL.md')
    assert.match(evidence.output,/project checks/)
  }
})

test('a symlink cannot supply README evidence', async t => {
  const root = project(t)
  enqueue(root,{id:'guide',title:'Write docs',kind:'readme'})
  const [result] = await run(root,config,async task => {
    const {role,cwd} = task
    if (role === 'build') symlinkSync(cli,join(cwd,'README.md'))
    return specReply(task) ?? {text:'done'}
  })
  assert.equal(result.state,'held')
  assert.match(result.error,/type change/)
})
