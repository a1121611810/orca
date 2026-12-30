// node prepare.cjs <root> <home>: invented accounts, stand-in programs and a finished-onboarding profile
const fs = require('node:fs'), path = require('node:path')
const [root, home] = process.argv.slice(2)
const j = (...p) => path.join(root, ...p), mk = d => fs.mkdirSync(d, { recursive: true, mode: 0o700 })
const w = (f, v) => fs.writeFileSync(f, JSON.stringify(v), { mode: 0o600 })
for (const d of ['data', 'bin', 'project', 'tmp', 'claude', 'codex']) mk(j(d)); mk(home)
const q = s => `'${s}'`
for (const a of ['claude', 'codex']) fs.writeFileSync(j('bin', a), `#!/bin/sh\ncase "$1" in --version|-v) echo '${a === 'claude' ? '2.1.326 (Claude Code)' : 'codex-cli 0.170.0'}'; exit 0;; esac\nexec ${q(process.execPath)} ${q(path.join(__dirname, 'agent.cjs'))} ${q(root)} ${a} "$@"\n`, { mode: 0o755 })
for (const a of 'acli agy aider amp ante auggie autohand cline cn codebuddy codebuff command-code copilot crush cursor-agent devin droid dsh-tui freebuff gemini goose grok hermes jcode kilo kimi kiro-cli mcode mimo muse omp openclaude openclaw opencode opencode2 pi prime-agent qodercli qoderclicn qwen reasonix traecli vibe zcode gdbus secret-tool'.split(' '))
  fs.writeFileSync(j('bin', a), `#!/bin/sh\necho ${a} >> ${q(j('others.log'))}\nexit 1\n`, { mode: 0o755 })
fs.writeFileSync(j('project', 'README.md'), '# Fixture\n')
const now = Date.now(), meta = { createdAt: now, updatedAt: now, lastAuthenticatedAt: now }
function codexAuth(dir, l) {
  mk(dir)
  const claims = { email: `codex-${l}@example.invalid`, exp: Math.floor(now / 1000) + 864000, 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-' + l, chatgpt_plan_type: 'pro' } }
  const token = 'e30.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture'
  w(path.join(dir, 'auth.json'), { auth_mode: 'chatgpt', last_refresh: new Date(now).toISOString(), tokens: { access_token: token, id_token: token, refresh_token: 'fixture', account_id: 'fixture-' + l } })
  fs.writeFileSync(path.join(dir, 'config.toml'), 'chatgpt_base_url = "http://127.0.0.1:1"\n')
}
codexAuth(j('codex'), 'system')
const codexManagedAccounts = ['a', 'b'].map(l => { const id = 'codex-' + l, managedHomePath = j('data', 'codex-accounts', id, 'home'); codexAuth(managedHomePath, l); fs.writeFileSync(path.join(managedHomePath, '.orca-managed-home'), id + '\n'); return { id, email: id + '@example.invalid', managedHomePath, managedHomeRuntime: 'host', providerAccountId: 'fixture-' + l, ...meta } })
const claudeManagedAccounts = ['a', 'b'].map(l => { const id = 'claude-' + l, managedAuthPath = j('data', 'claude-profiles', id, 'home'); mk(managedAuthPath)
  w(path.join(managedAuthPath, '.credentials.json'), { claudeAiOauth: { accessToken: 'fixture-' + l, refreshToken: 'fixture', expiresAt: now + 864000000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } })
  w(path.join(managedAuthPath, '.claude.json'), { hasCompletedOnboarding: true, oauthAccount: { emailAddress: id + '@example.invalid', accountUuid: id, organizationUuid: 'fixture-organization' } })
  return { id, email: id + '@example.invalid', managedAuthPath, managedAuthRuntime: 'host', authMethod: 'subscription-oauth', ...meta } })
w(j('data', 'orca-data.json'), {
  settings: { codexManagedAccounts, claudeManagedAccounts, activeCodexManagedAccountId: 'codex-a', activeClaudeManagedAccountId: 'claude-a',
    telemetry: { optedIn: true, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false },
    sidebarSectionsIntro: 'dismissed', floatingTerminalEnabled: false, rightSidebarOpenByDefault: false, nativeChatProviders: { claude: true, codex: true },
    agentCmdOverrides: { claude: `"${j('bin', 'claude')}"`, codex: `"${j('bin', 'codex')}"` } },
  onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
  ui: { contextualToursAutoEligible: false, worktreeCardsIntroNoticeSeen: true, browserImportHintHidden: true, codexTerminalServerIsolationNoticeSeen: true, starNagCompleted: true, appRailIntroSeen: true, rightSidebarOpen: false }
})
