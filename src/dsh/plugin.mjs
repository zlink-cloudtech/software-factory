import { tools } from '../contract.mjs'
import { codeOf, ensure, failure } from '../core/errors.mjs'
import { runService } from '../core/run.mjs'
import { validateInput } from '../core/rules.mjs'
import { storeFor } from '../local/store.mjs'
import { workspaceAt } from '../local/workspace.mjs'
import { bindHost } from './bindings.mjs'
import { roleScope } from './roles.mjs'

export const name = 'software-factory'
export const inject = ['tools', 'subagents', 'workingDirectory', 'approval', 'sandboxPolicy', 'shell', 'fs']

function renderText(tool, value) {
  if (tool !== 'factory_diff' || value.ok === false) return JSON.stringify(value)
  // DSH can trim tool content at 8192 code points. Escape only the header
  // so every page fits, leaving the structured value intact for tools/result.
  const { path, offset, next, text } = value
  return JSON.stringify({ path, offset, next }) + '\n' + text
}

export function apply(ctx) {
  const scope = roleScope(ctx)
  for (const [tool, [description, parameters]] of Object.entries(tools)) {
    ctx.tools.register({
      name: tool, description, parameters,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_, value) => [{ type: 'text', text: renderText(tool, value) }]
      },
      async execute(args, exec) {
        try {
          ensure(scope.permits(exec.agent, tool) && !exec.host && !exec.parent, 'CAPABILITY_MISSING')
          const child = scope.binding(exec.agent)
          if (child) {
            validateInput(tool, args)
            scope.local(exec.agent, child.root)
            if (tool === 'factory_files') return child.view.list(args)
            ensure(tool === 'factory_diff', 'CAPABILITY_MISSING')
            return await child.view.diff(args, exec.signal)
          }
          const session = exec.agent.session
          const directory = ctx.workingDirectory.get(session)
          scope.local(exec.agent, directory)
          const workspace = workspaceAt(directory)
          const host = bindHost(ctx, scope, exec, workspace.root)
          const call = runService({ workspace, store: storeFor(workspace.root), sessionId: session.id, host })
          return await call(tool, args, exec.signal)
        } catch (error) {
          // DSH persists tool content. Never echo unknown exception text.
          return failure(codeOf(error))
        }
      }
    })
  }
}
