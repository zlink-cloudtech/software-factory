// A real child process holds a stage open after "started" is committed.
// Only used by recovery.test.mjs with a disposable project and HOME.
import { writeFileSync } from 'node:fs'
import { runService } from '../src/core/run.mjs'
import { storeFor } from '../src/local/store.mjs'
import { workspaceAt } from '../src/local/workspace.mjs'

const workspace = workspaceAt(process.cwd())
const store = storeFor(workspace.root)
const { id, revision } = store.latest()
const host = {
  assertLocal() {},
  async delegate({ run }) {
    if (run.stage === 'build') writeFileSync('sum.js', 'unfinished change\n')
    process.send(run.stage)
    await new Promise(resolve => process.once('message', resolve))
  }
}
const call = runService({ workspace, store, host, sessionId: 'caller' })
await call('factory_step', { id, revision }, new AbortController().signal)
