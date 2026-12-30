// Offline stand-in for two agent programs: node agent.cjs <root> <claude|codex> ...args
const fs = require('node:fs'), path = require('node:path'), { randomUUID } = require('node:crypto')
const [root, agent, ...args] = process.argv.slice(2)
const env = process.env
const chat = agent === 'claude' ? args.some(a => a.startsWith('--input-format')) : args.includes('app-server')
const home = agent === 'claude' ? env.CLAUDE_CONFIG_DIR || path.join(env.HOME, '.claude') : env.CODEX_HOME || path.join(env.HOME, '.codex')
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
function account() {
  if (agent === 'codex') return readJson(path.join(home, 'auth.json'))?.tokens?.account_id?.replace('fixture-', '') ?? 'none'
  const seen = [readJson(path.join(home, '.claude.json'))?.oauthAccount?.accountUuid, readJson(path.join(home, '.credentials.json'))?.claudeAiOauth?.accessToken, home.split('/').find(p => /^claude-[ab]$/.test(p))]
  return [...new Set(seen.filter(Boolean).map(s => s.replace(/^(claude|fixture)-/, '')))].join('+') || 'none'
}
const log = (event, more = {}) => fs.appendFileSync(path.join(root, 'agent.jsonl'), JSON.stringify({ t: Date.now(), agent, pid: process.pid, event, account: account(), ...more }) + '\n')
const slow = () => readJson(path.join(root, 'control.json'))?.slowMs ?? 0
const write = v => process.stdout.write(JSON.stringify(v) + '\n')
const val = n => { const j = args.find(a => a.startsWith(n + '=')); if (j) return j.slice(n.length + 1); const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1] }
const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p?.text ?? '').join('\n') : ''
function lines(cb) {
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) try { cb(JSON.parse(l)) } catch (e) { log('error', { message: String(e).slice(0, 160) }) } } })
  process.stdin.on('end', () => process.exit(0))
}
if (agent === 'claude' && args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: `claude-${account()}@example.invalid`, subscriptionType: 'max' })); process.exit(0) }
if (agent === 'codex' && args[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0) }
if (args.includes('-p') || args.includes('--print') && !chat || args[0] === 'exec' || args.includes('--help')) { log('oneshot'); process.exit(args.includes('--help') ? 0 : 1) }
if (!chat) {
  log('terminal')
  process.stdout.write(`Stand-in ${agent} terminal account=${account()}\r\n`)
  process.stdin.on('data', d => { if (String(d).includes('\u0004')) process.exit(0) })
  process.stdin.on('end', () => process.exit(0))
  setInterval(() => {}, 60000)
} else if (agent === 'claude') {
  const resume = val('--resume')
  const sid = val('--session-id') ?? resume ?? randomUUID()
  const dir = path.join(home, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  const file = path.join(dir, sid + '.jsonl')
  const saved = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []
  log('spawn', { sid, resume: !!resume, found: fs.existsSync(file) })
  if (resume && !fs.existsSync(file)) { console.error('No conversation found with session ID: ' + resume); process.exit(1) }
  const wait = slow()
  const model = v => ({ value: v, resolvedModel: 'claude-opus-5-5', displayName: 'Default', description: 'Stand-in', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] })
  const init = { commands: [], models: [model('default')], account: { tokenSource: 'claude.ai', apiProvider: 'firstParty', email: `claude-${account()}@example.invalid`, subscriptionType: 'max' }, capabilities: ['interrupt_receipt_v1'], agents: [], output_style: 'default', available_output_styles: ['default'] }
  let sentInit = false
  const persist = (type, message, uuid) => { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(file, JSON.stringify({ parentUuid: saved().at(-1)?.uuid ?? null, isSidechain: false, userType: 'external', cwd: process.cwd(), sessionId: sid, version: '2.1.326', type, message, uuid, timestamp: new Date().toISOString() }) + '\n') }
  lines(f => {
    if (f.type === 'user') {
      const text = textOf(f.message?.content)
      log('prompt', { sid, text })
      f.uuid ??= randomUUID()
      write({ ...f, session_id: sid, isReplay: true })
      persist('user', { role: 'user', content: f.message.content }, f.uuid)
      const n = saved().filter(r => r.type === 'user').length
      const reply = `Stand-in reply ${n} from account ${account()} to ${text.match(/tok-\w+/g)?.at(-1) ?? 'message'}`
      const message = { id: 'msg_' + randomUUID().replaceAll('-', ''), type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
      setTimeout(() => {
        const uuid = randomUUID()
        write({ type: 'assistant', uuid, session_id: sid, parent_tool_use_id: null, message })
        persist('assistant', message, uuid)
        write({ type: 'result', subtype: 'success', uuid: randomUUID(), session_id: sid, is_error: false, duration_ms: 50, duration_api_ms: 50, num_turns: 1, total_cost_usd: 0, usage: message.usage, terminal_reason: 'completed', result: reply })
        log('reply', { sid, n })
      }, 40)
      return
    }
    if (f.type !== 'control_request') return
    const sub = f.request?.subtype
    const answer = () => {
      write({ type: 'control_response', response: { subtype: 'success', request_id: f.request_id, response: sub === 'initialize' ? init : {} } })
      if (sub === 'initialize' && !sentInit) { sentInit = true; write({ type: 'system', subtype: 'init', session_id: sid, uuid: randomUUID(), cwd: process.cwd(), tools: [], mcp_servers: [], model: 'claude-opus-5-5', permissionMode: 'default', slash_commands: [], apiKeySource: 'none', claude_code_version: '2.1.326', output_style: 'default', agents: [], skills: [], plugins: [] }) }
    }
    sub === 'initialize' && wait ? setTimeout(answer, wait) : answer()
  })
} else {
  log('spawn', {})
  const wait = slow(), threads = new Map(), M = 'gpt-5.6'
  const models = [{ id: M, model: M, displayName: 'GPT-5.6', description: 'Stand-in', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort, description: '' })), serviceTiers: [] }]
  const facts = {
    initialize: () => ({ userAgent: 'codex_cli_rs/0.170.0 (stand-in)' }), 'model/list': () => ({ data: models, nextCursor: null }),
    'config/read': () => ({ config: { model: null, model_reasoning_effort: null, model_provider: null, cli_auth_credentials_store: 'file', service_tier: null } }), 'config/batchWrite': () => ({}),
    'account/read': () => ({ account: { type: 'chatgpt', email: `codex-${account()}@example.invalid`, planType: 'pro' }, requiresOpenaiAuth: true }),
    'account/rateLimits/read': () => ({ rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Math.round(Date.now() / 1000) + 7200 }, secondary: null, planType: 'pro' } }),
    'skills/list': () => ({ data: [] }), 'skills/extraRoots/set': () => ({}), 'hooks/list': () => ({ data: [] }), 'mcpServerStatus/list': () => ({ data: [], nextCursor: null }), 'thread/turns/list': () => ({ data: [], nextCursor: null }), 'thread/unsubscribe': () => ({}), 'thread/backgroundTerminals/list': () => ({ data: [], nextCursor: null }), 'thread/goal/get': () => ({ goal: null }), 'thread/settings/update': () => ({}), 'thread/name/set': () => ({})
  }
  const note = (method, params) => write({ method, params })
  const find = (dir, id) => { for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) { const p = path.join(dir, e.name); if (fs.statSync(p).isDirectory()) { const r = find(p, id); if (r) return r } else if (e.name.endsWith(id + '.jsonl')) return p } }
  const open = (id, file, params) => {
    threads.set(id, file)
    return { thread: { id, turns: [], historyMode: 'paginated', path: file, cwd: params.cwd ?? process.cwd() }, model: params.model || M, reasoningEffort: 'medium', serviceTier: null, approvalPolicy: params.approvalPolicy ?? 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } }
  }
  const row = (file, type, payload) => fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n')
  const handle = (m, p) => {
    if (facts[m]) return facts[m]()
    if (m === 'thread/start') {
      const id = randomUUID(), now = new Date().toISOString()
      const dir = path.join(home, 'sessions', ...now.slice(0, 10).split('-'))
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `rollout-${now.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`)
      row(file, 'session_meta', { id, timestamp: now, cwd: p.cwd ?? process.cwd(), originator: 'orca', cli_version: '0.170.0', source: 'app-server', model_provider: 'openai' })
      log('thread', { sid: id, resume: false })
      setImmediate(() => note('thread/started', { thread: { id } }))
      return open(id, file, p)
    }
    if (m === 'thread/resume') {
      const file = find(path.join(home, 'sessions'), p.threadId)
      log('thread', { sid: p.threadId, resume: true, found: !!file })
      if (!file) throw Object.assign(Error('no rollout found for thread id ' + p.threadId), { code: -32600 })
      return open(p.threadId, file, p)
    }
    if (m === 'thread/loaded/list') return { data: [...threads.keys()], nextCursor: null }
    if (m === 'thread/read') return { thread: { id: p.threadId, turns: [] } }
    if (m === 'turn/interrupt') throw Object.assign(Error('no active turn to interrupt'), { code: -32600 })
    if (m === 'turn/start') {
      const threadId = p.threadId, file = threads.get(threadId), turnId = randomUUID(), text = textOf(p.input), startedAt = Math.round(Date.now() / 1000)
      log('prompt', { sid: threadId, text })
      row(file, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
      const n = fs.readFileSync(file, 'utf8').split('\n').filter(l => l.includes('"role":"user"')).length
      const reply = `Stand-in reply ${n} from account ${account()} to ${text.match(/tok-\w+/g)?.at(-1) ?? 'message'}`
      row(file, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: reply }] })
      const turn = x => ({ id: turnId, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null, startedAt, completedAt: null, durationMs: null, ...x })
      const item = body => { for (const s of ['started', 'completed']) note('item/' + s, { threadId, turnId, [s + 'AtMs']: Date.now(), item: s === 'started' && body.type === 'agentMessage' ? { ...body, text: '' } : body }) }
      setTimeout(() => {
        note('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } })
        note('turn/started', { threadId, turn: turn({}) })
        item({ type: 'userMessage', id: randomUUID(), clientId: p.clientUserMessageId ?? randomUUID(), content: p.input })
        item({ type: 'agentMessage', id: 'msg_' + randomUUID(), text: reply })
        note('turn/completed', { threadId, turn: turn({ status: 'completed', completedAt: startedAt, durationMs: 40 }) })
        note('thread/status/changed', { threadId, status: { type: 'idle' } })
        log('reply', { sid: threadId, n })
      }, 40)
      return { turn: { id: turnId, status: 'inProgress', items: [], error: null } }
    }
    throw Object.assign(Error('stand-in does not answer ' + m), { code: -32601 })
  }
  lines(f => {
    if (!f.method || f.id === undefined) return
    const go = () => { try { write({ id: f.id, result: handle(f.method, f.params ?? {}) }) } catch (e) { write({ id: f.id, error: { code: e.code ?? -32603, message: e.message } }) } }
    ;(f.method === 'thread/start' || f.method === 'thread/resume') && wait ? setTimeout(go, wait) : go()
  })
}
