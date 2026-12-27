import { withoutApprovalKeys } from '../approval.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const uuid = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
const label = value => typeof value === 'string' && value.length > 0 && value.length <= 128 &&
  value === value.trim() && !/^-|[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
const local = ['--environment', 'local', '--json']

// One deadline includes discovery, scheduling and the final seat check.
export function remaining({ deadline = Infinity, signal }) {
  signal?.throwIfAborted()
  if (deadline === Infinity) return 30_000
  const ms = deadline - Date.now()
  if (!Number.isSafeInteger(deadline) || ms <= 0) {
    throw Error('Orca 群回执超时，请核对原生群与一次性排程，勿直接重发')
  }
  return ms
}

// Return only the result. Both stdout and stderr can contain unrelated private
// material, even on failure. Never retry a send with an uncertain receipt.
function native(args, timeout) {
  const result = spawnSync('orca', args, {
    env: withoutApprovalKeys(process.env),
    encoding: 'utf8', timeout: Math.min(timeout, 30_000), maxBuffer: 8 * 1024 * 1024, stdio: ['ignore','pipe','ignore']
  })
  if (result.status !== 0) return null
  try {
    const reply = JSON.parse(result.stdout)
    return reply.ok === true ? reply.result : null
  } catch { return null }
}

function validate(seat, token) {
  if (typeof token !== 'string' || !/^SF_[a-f0-9]{32}$/.test(token) ||
      !uuid(seat?.groupId) || !uuid(seat.botId) || !label(seat.groupName) || !label(seat.botName) ||
      typeof seat.sessionId !== 'string' || !seat.sessionId.startsWith('bot-group-member-') ||
      !uuid(seat.sessionId.slice('bot-group-member-'.length))) throw Error('无效的 Orca 群席位或派单标记')
}

function ownerHome(seat, run) {
  const result = run(['bot', 'chats', '--bot', seat.botId, ...local])
  if (result?.bot !== seat.botName || !Array.isArray(result.chats)) throw Error('无法核实 Orca 机器人会话')
  const homes = result.chats.filter(c => c?.home === true && c.homeOf === 'owner')
  const rooms = result.chats.filter(c => c?.id === seat.sessionId || c?.title === seat.groupName)
  if (homes.length !== 1 || !uuid(homes[0].id) ||
      result.chats.filter(c => c?.id === homes[0].id).length !== 1 ||
      rooms.length !== 1 || rooms[0].id !== seat.sessionId || rooms[0].title !== seat.groupName ||
      rooms[0].home !== false) throw Error('无法唯一确认 Orca 机主 Home 和目标群席位')
  return homes[0].id
}

function privateFile(path, prompt) {
  try {
    if (typeof path !== 'string' || !isAbsolute(path) || path !== resolve(path) ||
        /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(path) || /[\r\n]$/.test(prompt)) throw Error()
    // macOS aliases /tmp and /var. Resolve only the trusted temp root, not
    // arbitrary symlinks in descendants used to carry the public handoff.
    const roots = [tmpdir(), '/tmp'].flatMap(dir => [resolve(dir), realpathSync(dir)])
    const root = roots.find(dir => path.startsWith(dir + sep))
    if (!root || dirname(path) === root) throw Error()
    let dir = root
    for (const part of relative(root, dirname(path)).split(sep)) {
      dir = join(dir, part)
      if (!lstatSync(dir).isDirectory()) throw Error()
    }
    const parent = lstatSync(dir)
    const file = lstatSync(path)
    if (parent.uid !== process.getuid() || (parent.mode & 0o077) ||
        file.uid !== parent.uid || !file.isFile() || file.nlink !== 1 || (file.mode & 0o177) ||
        file.size !== Buffer.byteLength(prompt) || !readFileSync(path).equals(Buffer.from(prompt))) throw Error()
    return 'cat ' + quote(path)
  } catch { throw Error('Orca 派单说明文件不在私有临时目录、权限异常或内容不一致') }
}

function instruction(seat, token, prompt, promptFile, expires) {
  // Compute the deadline when Home executes the command. Append a sentinel
  // because shell command substitution otherwise strips trailing newlines.
  const decode = 'process.stdout.write(Buffer.from(process.argv[1],"base64").toString("utf8") + "_")'
  const fromFile = promptFile !== undefined
  const read = fromFile ? privateFile(promptFile, prompt) :
    'node -e ' + quote(decode) + ' ' + quote(Buffer.from(prompt).toString('base64'))
  // Home must fail closed if the file changes or the encoded text is mistyped.
  const hash = createHash('sha256').update(prompt).digest('hex')
  const deadline = 'if(require("node:crypto").hash("sha256",process.argv[1])!=="' + hash + '")process.exit(1);' +
    'const by=Date.now()+10000;if(by>=' + expires + ')process.exit(1);' +
    'console.log(new Date(by).toISOString().slice(0,19)+"Z")'
  const value = fromFile ? '"$factory_prompt"' : '"$' + '{factory_prompt%_}"'
  const command = [
    'factory_prompt=$(' + read + ')',
    'factory_by=$(node -e ' + quote(deadline) + ' -- ' + value + ')',
    'orca automations create --name ' + quote('Factory ' + token) + ' --bot ' + quote(seat.botName) +
      ' --runs-in ' + quote('chat:' + seat.sessionId) + ' --once --by "$factory_by"' +
      ' --prompt ' + value + ' ' + local.join(' ')
  ].join(' && ')
  return [
    '仅在机主 Home 原样执行以下一条命令一次，为本机器人在指定群席位安排单次任务。',
    '提示词仅为群内简短说明。禁止在 Home 执行任务、转述工单、修改 SOUL 或文件、私聊派发、发送到其他会话或更改排程。',
    '无论成功、失败或结果不明均不得重试或补发。只回复排程是否成功，不输出提示词或工单内容。',
    command
  ].join('\n')
}

// Never forward the ticket subject or body to Home. The caller supplies a
// short, group-visible prompt containing only the public handoff and token.
export function scheduleTurn(seat, { token, prompt, promptFile, deadline = Infinity, signal }, run = native) {
  validate(seat, token)
  const budget = { deadline, signal }
  remaining(budget)
  if (typeof prompt !== 'string' || Buffer.byteLength(prompt) > 4096 ||
      !new RegExp('(?:^|[^a-zA-Z0-9_])' + token + '(?![a-zA-Z0-9_])').test(prompt) ||
      /[\0\p{Cs}]/u.test(prompt)) throw Error('无效的 Orca 群派单说明')
  const message = instruction(seat, token, prompt, promptFile, deadline)
  const homeId = ownerHome(seat, args => run(args, remaining(budget)))
  const timeout = remaining(budget)
  if (timeout <= 10_000) throw Error('Orca 群排程剩余时间不足，未发起请求')
  const receipt = run(['agent', 'send', homeId, message, ...local], timeout)?.receipt
  if (receipt?.orcaSessionId !== homeId || !uuid(receipt.requestId)) {
    throw Error('Orca 排程请求回执无法确认，请核实原排程，禁止重发')
  }
  return { requestId: receipt.requestId, homeId }
}

export function inspectSchedule(seat, token, run = native, budget = {}) {
  validate(seat, token)
  const list = run(['automations', 'list', ...local], remaining(budget))?.automations
  if (!Array.isArray(list)) throw Error('无法读取 Orca 排程')
  const matches = list.filter(item => item?.name === 'Factory ' + token)
  if (!matches.length) return null
  const [{ id, bot, once, rrule, executionTargetType }] = matches
  if (matches.length !== 1 || !uuid(id) || bot?.botId !== seat.botId || bot.runsIn !== 'chat' ||
      bot.chat?.sessionId !== seat.sessionId || (bot.chat.title != null && bot.chat.title !== seat.groupName) ||
      (bot.resultsTo != null && bot.resultsTo !== 'chat') || (executionTargetType != null && executionTargetType !== 'local') ||
      rrule != null || !Number.isSafeInteger(once?.by) || once.by <= 0 || once.by > 8.64e15) {
    throw Error('Orca 单次排程重复或与群席位不一致，禁止重发')
  }
  return { automationId: id }
}
