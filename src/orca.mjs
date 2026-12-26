// One request per role. The parent limits the lifetime of this process group.
// Killing it stops local waiting, not a bot that already received the question.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const { ORCA_TERMINAL_HANDLE: handle, FACTORY_ROLE: role, FACTORY_PERMISSION: permission } = process.env
const bot = process.argv[2]
// Roster checks and worktree allocation target this machine. Keep dispatch
// and inbox reads on the same host without passing pairing credentials along.
const localEnv = { ...process.env }
delete localEnv.ORCA_ENVIRONMENT
delete localEnv.ORCA_PAIRING_CODE

function call(action, args, input = '') {
  const proc = spawnSync('orca', ['orchestration', action, ...args, '--json'], {
    env: localEnv, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024
  })
  if (proc.error || proc.status !== 0) throw Error()
  const response = JSON.parse(proc.stdout)
  if (response.ok === false || !response.result) throw Error()
  return response.result
}

function finalAnswer(messages, id, marker) {
  let answer
  for (const message of messages) {
    if (message?.thread_id !== id || message.to_handle !== handle) continue
    let payload
    try { payload = JSON.parse(message.payload) } catch { continue }
    if (payload?.requestId !== id || payload?.botAnswer?.from !== bot || typeof message.body !== 'string') continue
    const match = /^([^\r\n]*)\r?\n([\s\S]+)$/.exec(message.body)
    if (match?.[1] !== marker || !match[2].trim()) continue
    // Duplicated deliveries are harmless. Conflicting finals must never
    // approve a candidate merely because MERGE happened to arrive first.
    if (answer !== undefined && answer !== match[2]) throw Error('Conflicting Orca replies')
    answer = match[2]
  }
  return answer
}

async function run() {
  const prompt = readFileSync(0, 'utf8')
  if (!handle?.trim() || !bot || !role || !prompt.trim()) throw Error()
  const nonce = randomUUID().replaceAll('-', '')
  const marker = 'FACTORY_RESULT_' + nonce
  const wd = process.cwd().replaceAll("'", "'\\''")
  const body = [
    '你在独立新会话中执行一项软件工厂岗位任务。禁止转派、委托、使用其他机器人或启动另一条工厂流水线。',
    "开始前先执行 cd -- '" + wd + "' 并核对 pwd。所有命令均须在该绝对路径的 Git 工作树中执行，禁止在机器人主目录或其他工作树操作。无法进入时不要在其他位置执行。",
    permission === 'workspace-write' ? '限本工单范围写入工作树，禁止自行提交。' : '只读岗位，禁止写入项目文件。',
    prompt,
    '只在本次工作全部结束后回复一次，禁止发送中途回执。请用 orca orchestration reply --id <收到的消息 ID> --body-file - 将最终结果经标准输入回传，不能只在聊天里回答。',
    '回复正文第一行必须单独原样写出下方标记，第二行开始为完整证据与结论。评审或审批须严格遵守指定末行裁定。不要加代码围栏或前言。',
    marker
  ].join('\n\n')
  // Never retry a send, even if the acknowledgement is lost.
  const { messageId } = call('send', ['--from', handle, '--to', 'bot:' + (process.argv[3] || bot), '--chat', 'new',
    '--type', 'question', '--subject', 'Factory ' + role + ' ' + nonce, '--body-file', '-'], body)
  if (typeof messageId !== 'string' || !messageId.trim()) throw Error()
  for (;;) {
    const { messages } = call('inbox', ['--terminal', handle, '--limit', '100', '--full'])
    if (!Array.isArray(messages)) throw Error()
    const result = finalAnswer(messages, messageId, marker)
    if (result) return result
    await sleep(3000)
  }
}

// CLI responses may contain unrelated inbox mail. Never forward diagnostics.
try { process.stdout.write(await run()) } catch { process.exitCode = 1 }
