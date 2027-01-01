import roles from '../teams/factory.json' with { type: 'json' }

export const PRESET = 'software-factory'
export const DSH_VERSION = '0.3.0-rc.3'
export const PACKAGE = '@zlink-cloudtech/software-factory'
export const limits = Object.freeze({
  repairs: 2, designRevisions: 2, questions: 3, maxFiles: 32, fileBytes: 512 * 1024, patchBytes: 2 * 1024 * 1024,
  roleMs: 600_000, checkMs: 120_000, approvalMs: 120_000, diffPage: 6_000, summaryUnits: 2_000
})
export const checkCommands = ['sh scripts/check', 'npm run check', 'npm test']
export const terminal = stage => stage === 'ready' || stage === 'closed'
export { roles }
export const roleFor = stage => stage === 'design_review' ? 'review' : stage
export const designChecks = ['impact', 'solution', 'iterations', 'dependencies', 'verification']

// The installed host enforces a subset of JSON Schema. Length, uniqueness,
// relationships and authority are checked separately by Factory.
const str = { type: 'string' }
const num = { type: 'integer' }
const list = items => ({ type: 'array', items })
const object = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false })
const target = { id: str, revision: num }
const escalation = { target: str, issue: str }
const summary = object({ summary: str, ...escalation }, [])
const spec = object({
  background: str, goal: str, scenarios: list(str), scope: list(str), nonGoals: list(str), constraints: list(str),
  facts: list(object({ source: str, text: str })), assumptions: list(str),
  hostChecks: list(object({ reference: str, path: str, criterion: str }))
})
export const specFields = [...Object.keys(spec.properties), 'criteria']
const question = object({
  field: str, header: str, text: str, options: list(object({ label: str, reason: str }))
})
const evidence = list(object({ id: str, satisfied: { type: 'boolean' }, reason: str }))
export const outputs = {
  product: object({
    questions: list(question), spec, criteria: list(object({ id: str, text: str, verify: str }))
  }),
  architect: object({
    impacts: list(object({ level: str, name: str, source: str, change: str, risk: str, regression: str })),
    solution: str,
    iterations: list(object({ goal: str, criteria: list(str), completion: str })),
    tasks: list(object({
      id: str, iteration: num, round: num, objective: str, criteria: list(str), dependsOn: list(str),
      writePaths: list(str), deliverables: list(str), testPaths: list(str), verification: str
    })),
    ...escalation
  }, []),
  design_review: object({ evidence, findings: list(str), productIssues: list(str) }),
  build: summary,
  repair: summary,
  review: object({ evidence, findings: list(str) })
}

export const tools = {
  factory_start: ['Start one request in this clean local Git project. Supply a concise request without secrets.', object({ request: str })],
  factory_status: ['Read the latest run and its next action. Check this before continuing or retrying.', object({})],
  factory_step: ['Advance one stage using the latest id and revision. In clarify or confirm_spec, Factory asks the user through DSH and records the answer itself.', object(target)],
  factory_resume: ['Only on explicit user request after inspecting work and residual processes. Ask DSH to authorize restoring an interrupted stage.', object(target)],
  factory_close: ['Only on explicit user request after inspection. Ask DSH to authorize ending an unfinished run without deleting changes.', object(target)],
  factory_files: ['List permitted project paths. Optional filter matches part of a path. Continue using the next offset.', object({ filter: str, offset: num }, [])],
  factory_diff: ['Read the candidate diff for one relative path. The first line is a JSON header followed by raw diff text. Follow every non-null next offset until complete.', object({ path: str, offset: num }, ['path'])]
}
export const mainTools = ['factory_start', 'factory_status', 'factory_step', 'factory_resume', 'factory_close']
export const BUNDLE = PACKAGE + '-dsh'
