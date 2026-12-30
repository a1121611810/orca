// node drive.cjs <fixtureRoot> <electronHome> <sinkPort> <rounds> main=<tree> pr=<tree>
// Alternates two builds of the app against stand-in programs, prints CASE lines and writes results.json.
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process')
const [fixtureRoot, home, sinkPort, rounds, ...pairs] = process.argv.slice(2)
const trees = Object.fromEntries(pairs.map(p => p.split('=')))
const { _electron } = require(path.join(trees.pr, 'node_modules/playwright-core'))
const electron = require(path.join(trees.pr, 'node_modules/electron'))
const mac = process.platform === 'darwin'
if (mac && process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw Error('Hosted runner only')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const say = (build, name, r) => { results.push({ build, name, ...r }); console.log('CASE ' + JSON.stringify({ build, name, ...r })); fs.writeFileSync(path.join(fixtureRoot, 'results.json'), JSON.stringify(results, null, 1)) }
const brief = e => String(e?.message ?? e).split('\n')[0].replaceAll(fixtureRoot, '<root>').replaceAll(process.env.HOME ?? '~~', '<home>').slice(0, 200)
const state = {}
for (const b of Object.keys(trees)) state[b] = { root: path.join(fixtureRoot, b), chats: {}, n: 0 }
const events = b => { try { return fs.readFileSync(path.join(state[b].root, 'agent.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) } catch { return [] } }
async function until(fn, ms, what) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw Error('timed out: ' + what); await sleep(40) } }
const token = b => 'tok-' + b + ++state[b].n + 'x' + Date.now().toString(36)
const control = (b, v) => fs.writeFileSync(path.join(state[b].root, 'control.json'), JSON.stringify(v))
async function rpc(page, method, params, ms = 20000) {
  let timer
  const r = await Promise.race([page.evaluate(a => window.api.runtime.call(a), { method, params }), new Promise((_, x) => { timer = setTimeout(() => x(Error('rpc deadline ' + method)), ms) })]).finally(() => clearTimeout(timer))
  if (!r.ok) throw Error(method + ' ' + JSON.stringify(r.error))
  return r.result
}
async function start(b) {
  const S = state[b], j = (...p) => path.join(S.root, ...p), t = Date.now()
  const app = await _electron.launch({
    executablePath: electron,
    args: ['--password-store=basic', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', `--host-resolver-rules=MAP us.i.posthog.com 127.0.0.1:${sinkPort}`, '--ignore-certificate-errors',
      ...(mac ? [] : ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--ozone-platform=x11']), trees[b]],
    env: {
      HOME: home.replace('%b', b), USER: process.env.USER ?? 'fixture', LOGNAME: process.env.LOGNAME ?? 'fixture', SHELL: '/bin/bash', LANG: 'en_US.UTF-8',
      PATH: [j('bin'), path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
      ...(process.env.SECURITYSESSIONID ? { SECURITYSESSIONID: process.env.SECURITYSESSIONID } : {}),
      ...Object.fromEntries(['DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_DATA_DIRS'].flatMap(k => process.env[k] && !mac ? [[k, process.env[k]]] : [])),
      TMPDIR: j('tmp'), CLAUDE_CONFIG_DIR: j('claude'), CODEX_HOME: j('codex'), ORCA_E2E_HOME_DIR: home.replace('%b', b), ORCA_E2E_USER_DATA_DIR: j('data'),
      ORCA_DISABLE_MACOS_LOGIN_SHELL: '1', ORCA_BACKGROUND_LAUNCH: '1', ORCA_E2E_HEADLESS: '1', NODE_ENV: 'development',
      ...(fs.existsSync(path.join(trees[b], 'out/desktop-daemon-jit/orca-daemon-runtime')) ? { ORCA_DAEMON_JIT_RUNTIME: path.join(trees[b], 'out/desktop-daemon-jit/orca-daemon-runtime') } : {})
    }, timeout: 60000
  })
  const log = fs.createWriteStream(j('app.log'), { flags: 'a' })
  app.process().stdout?.pipe(log); app.process().stderr?.pipe(log)
  const data = await app.evaluate(({ app }) => app.getPath('userData'))
  if (fs.realpathSync(data) !== fs.realpathSync(j('data'))) { await app.close(); throw Error('wrong data folder') }
  const page = await app.firstWindow({ timeout: 45000 })
  page.setDefaultTimeout(8000)
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
  await page.waitForFunction(() => window.__store?.getState().workspaceSessionReady && window.api?.claudeAccounts, null, { timeout: 45000 })
  S.app = app; S.page = page
  if (!S.worktree) {
    const added = await rpc(page, 'repo.add', { path: j('project'), kind: 'folder', displayName: 'Fixture Folder' })
    S.worktree = (await rpc(page, 'worktree.list', {})).worktrees.find(w => w.repoId === added.repo.id || w.projectId === added.repo.id).id
  }
  return Date.now() - t
}
async function stop(b) {
  const S = state[b], p = S.app.process(), t = Date.now()
  const exited = new Promise(r => p.exitCode !== null || p.signalCode ? r(true) : p.once('exit', () => r(true)))
  await Promise.race([S.app.close().catch(() => {}), sleep(25000)])
  const clean = await Promise.race([exited, sleep(8000).then(() => false)])
  if (!clean) p.kill('SIGKILL')
  return { graceful: clean, ms: Date.now() - t }
}
const history = (b, sid) => rpc(state[b].page, 'agentSession.history', { sessionId: sid, direction: 'tail', limit: 60 })
// Everything after a send: when the program started, when it got the text, what came back.
async function settle(b, agent, tok, t0, before, ms = 30000) {
  const got = await until(() => events(b).find(e => e.event === 'prompt' && e.agent === agent && e.text.includes(tok)), ms, agent + ' never got the message')
  const spawn = events(b).slice(before).find(e => e.event === 'spawn' && e.pid === got.pid)
  return { ms: got.t - t0, startMs: spawn ? spawn.t - t0 : null, freshProcess: !!spawn, account: got.account, providerSid: got.sid }
}
async function shown(b, sid, tok, ms = 15000) {
  const text = await until(async () => { const s = JSON.stringify(await history(b, sid)); return new RegExp('Stand-in reply \\d+ from account [a-z+]+ to ' + tok).exec(s) && s }, ms, 'reply not in the chat')
  return { turn: Number(new RegExp('Stand-in reply (\\d+) from account [a-z+]+ to ' + tok).exec(text)[1]), text }
}
async function create(b, agent) {
  const S = state[b], tok = token(b), before = events(b).length
  const call = S.page.evaluate(async a => { const t0 = Date.now(); return { t0, r: await window.api.runtime.call({ method: 'agent.launch', params: a }) } }, { agent, surface: 'chat', presentation: 'focused', target: { kind: 'existing', worktree: S.worktree }, prompt: { text: 'Hello ' + tok, delivery: 'submit' } })
  const { t0, r } = await call
  if (!r.ok) throw Error('agent.launch ' + JSON.stringify(r.error))
  const sid = r.result.outcome?.sessionId
  if (!sid) throw Error('no chat opened: ' + JSON.stringify(r.result.outcome))
  const s = await settle(b, agent, tok, t0, before)
  await shown(b, sid, tok)
  return { sid, tok, ...s }
}
async function focus(b, sid) {
  await state[b].page.evaluate(sid => {
    const s = window.__store.getState()
    for (const [key, tabs] of Object.entries(s.unifiedTabsByWorktree)) { const tab = tabs.find(t => t.contentType === 'agent-session' && t.entityId === sid); if (tab) { s.setActiveView('terminal'); s.setActiveWorktree(key); s.activateTab(tab.id, { worktreeId: key }); return true } }
    return false
  }, sid)
}
async function rpcMutate(b, sid, method, fields) {
  return state[b].page.evaluate(async ({ sid, method, fields }) => {
    const canon = v => v === null || typeof v !== 'object' ? JSON.stringify(v ?? null) : Array.isArray(v) ? `[${v.map(canon).join(',')}]` : `{${Object.entries(v).filter(([, e]) => e !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, e]) => `${JSON.stringify(k)}:${canon(e)}`).join(',')}}`
    const tail = await window.api.runtime.call({ method: 'agentSession.history', params: { sessionId: sid, direction: 'tail', limit: 1 } })
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canon({ method, sessionId: sid, fields }))))
    const t0 = Date.now()
    const r = await window.api.runtime.call({ method, params: { envelope: { sessionId: sid, clientOperationId: `${t0}-${crypto.randomUUID().replaceAll('-', '')}`, expectedRuntimeFence: tail.result?.page?.fence ?? tail.result?.fence, payloadFingerprint: [...digest].map(x => x.toString(16).padStart(2, '0')).join('') }, ...fields } })
    if (!r.ok || r.result?.ok === false) throw Error(method + ' ' + JSON.stringify(r.error ?? r.result))
    return t0
  }, { sid, method, fields })
}
async function send(b, agent, sid) {
  const S = state[b], tok = token(b), before = events(b).length, text = 'Again ' + tok
  let t0, via = 'composer', note
  try {
    await focus(b, sid)
    const box = S.page.locator(`[data-native-chat-composer-scope$="${sid}"] .ProseMirror:visible`).first()
    await box.waitFor({ timeout: 6000 }); await box.click(); await S.page.keyboard.insertText(text)
    await until(async () => (await box.innerText()).includes(tok), 2000, 'typing')
    t0 = Date.now(); await S.page.keyboard.press('Enter')
    await until(async () => !(await box.innerText()).includes(tok), 2500, 'composer kept the text')
  } catch (e) { note = brief(e); via = 'rpc'; t0 = await rpcMutate(b, sid, 'agentSession.send', { body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }, delivery: 'queue-if-active' }) }
  const s = await settle(b, agent, tok, t0, before)
  return { via, ...(note ? { note } : {}), tok, ...s, ...(await shown(b, sid, tok)) }
}
const select = (b, l) => state[b].page.evaluate(async l => { await window.api.claudeAccounts.select({ accountId: 'claude-' + l }); await window.api.codexAccounts.select({ accountId: 'codex-' + l }); return [(await window.api.claudeAccounts.list()).activeAccountId, (await window.api.codexAccounts.list()).activeAccountId] }, l)
const pick = (r, extra = {}) => { const { text, tok, sid, providerSid, ...rest } = r; return { ...rest, ...extra } }
async function check(b, name, work) { try { say(b, name, { ok: true, ...(await work()) }) } catch (e) { say(b, name, { ok: false, error: brief(e) }) } }
const kept = (r, c) => ({ sameChat: r.providerSid === c.providerSid, historyKept: r.turn > 1 && c.toks.every(t => r.text.includes(t)) })
async function wake(b, agent, name) {
  const c = state[b].chats[agent]
  if (!c) throw Error('no earlier chat')
  const r = await send(b, agent, c.sid), k = kept(r, c)
  c.toks.push(r.tok)
  return pick(r, k)
}
const terminal = (b, agent, want) => check(b, `terminal ${agent} on ${want}`, async () => {
  const S = state[b], before = events(b).length
  await rpc(S.page, 'agent.launch', { agent, surface: 'terminal', presentation: 'focused', target: { kind: 'existing', worktree: S.worktree } })
  const e = await until(() => events(b).slice(before).find(e => e.event === 'terminal' && e.agent === agent), 20000, 'terminal program did not start')
  if (e.account !== want) throw Error('account ' + e.account)
  return { account: e.account }
})
function hosts(b) {
  const out = execFileSync('ps', mac ? ['-axo', 'pid=,command='] : ['-eo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1e8 })
  return [...new Set(out.split('\n').filter(l => l.includes(state[b].root) && /orca-daemon-runtime|daemon-entry/.test(l)).map(l => l.includes('orca-daemon-runtime') ? 'packaged terminal host (orca-daemon-runtime)' : 'development terminal host (daemon-entry)'))]
}
async function main() {
  const names = Object.keys(trees)
  for (let i = 0; i <= Number(rounds); i++) for (const b of i % 2 ? names : [...names].reverse()) {
    try {
      const readyMs = await start(b)
      if (i === 0) for (const agent of ['claude', 'codex']) await check(b, 'first chat ' + agent, async () => { const r = await create(b, agent); state[b].chats[agent] = { sid: r.sid, providerSid: r.providerSid, toks: [r.tok] }; return pick(r) })
      else {
        for (const agent of i % 2 ? ['claude', 'codex'] : ['codex', 'claude']) await check(b, 'after restart ' + agent, () => wake(b, agent))
        for (const agent of ['claude', 'codex', 'codex', 'claude']) await check(b, 'new chat ' + agent, async () => pick(await create(b, agent)))
      }
      say(b, 'app', { round: i, readyMs, stop: await stop(b) })
    } catch (e) { say(b, 'app', { ok: false, round: i, error: brief(e) }); await stop(b).catch(() => {}) }
  }
  for (const b of names) {
    try {
      await start(b)
      for (const a of ['claude', 'codex']) await check(b, 'live chat on A ' + a, () => wake(b, a))
      for (const a of ['claude', 'codex']) await terminal(b, a, 'a')
      await check(b, 'select B', async () => ({ active: await select(b, 'b') }))
      for (const a of ['claude', 'codex']) await check(b, 'after switch to B ' + a, () => wake(b, a))
      for (const a of ['claude', 'codex']) await terminal(b, a, 'b')
      say(b, 'terminal host', { ok: true, ran: hosts(b) })
      for (const agent of ['claude', 'codex']) await check(b, 'stop while starting ' + agent, async () => {
        const S = state[b], before = events(b).length, tok = token(b)
        control(b, { slowMs: 6000 })
        const r = await rpc(S.page, 'agent.launch', { agent, surface: 'chat', presentation: 'focused', target: { kind: 'existing', worktree: S.worktree }, prompt: { text: 'Stopped ' + tok, delivery: 'submit' } })
        const sid = r.outcome.sessionId
        await until(() => events(b).slice(before).find(e => e.event === 'spawn' || e.event === 'thread'), 15000, 'did not begin starting')
        await focus(b, sid)
        let via = 'button'
        const t0 = Date.now()
        try { await S.page.getByRole('button', { name: 'Stop the agent' }).first().click({ timeout: 3000 }) } catch { via = 'rpc'; await rpcMutate(b, sid, 'agentSession.cancel', {}) }
        const began = !events(b).some(e => e.event === 'prompt' && e.text.includes(tok))
        control(b, { slowMs: 0 })
        await sleep(1500)
        const s = await send(b, agent, sid)
        return pick(s, { stopVia: via, stoppedBeforeMessageArrived: began, stoppedMessageRan: events(b).some(e => e.event === 'prompt' && e.text.includes(tok)), sinceStopMs: Date.now() - t0 })
      })
      await stop(b); await start(b)
      for (const a of ['claude', 'codex']) await check(b, 'after restart on B ' + a, () => wake(b, a))
      say(b, 'app', { round: 'last', stop: await stop(b) })
    } catch (e) { say(b, 'app', { ok: false, round: 'last', error: brief(e) }); await stop(b).catch(() => {}) }
  }
  const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? { n: s.length, min: s[0], median: s[Math.floor(s.length / 2)], max: s.at(-1) } : { n: 0 } }
  for (const name of ['new chat claude', 'new chat codex', 'after restart claude', 'after restart codex']) for (const b of names) console.log('TIMES ' + JSON.stringify({ name, build: b, ...med(results.filter(r => r.build === b && r.name === name && r.ok).map(r => r.ms)), all: results.filter(r => r.build === b && r.name === name).map(r => r.ms ?? null) }))
  const sinkFile = path.join(fixtureRoot, 'sink.jsonl'), counts = {}
  let other = 0
  for (const l of fs.existsSync(sinkFile) ? fs.readFileSync(sinkFile, 'utf8').trim().split('\n').filter(Boolean) : []) { const n = JSON.parse(l).names; if (!n) other++; else for (const e of n) counts[e] = (counts[e] ?? 0) + 1 }
  console.log('SINK ' + JSON.stringify({ total: Object.values(counts).reduce((a, c) => a + c, 0), other, wsl: Object.entries(counts).filter(([k]) => /wsl/.test(k)), counts }))
  for (const b of names) { const f = path.join(state[b].root, 'others.log'); console.log('OTHER PROGRAMS ' + JSON.stringify({ build: b, called: fs.existsSync(f) ? [...new Set(fs.readFileSync(f, 'utf8').trim().split('\n'))] : [] })) }
}
main().catch(e => { console.log('DRIVER ' + brief(e)); process.exitCode = 1 }).finally(() => process.exit())
